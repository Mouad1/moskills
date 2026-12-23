// moskills OpenCode V2 plugin. Installed to .opencode/plugins/moskills/index.js.
// The plugin is a soft gate: it reuses the moskills CLI and never replaces the
// host-independent Git pre-commit hook.
import { spawnSync } from "node:child_process"
import { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { basename, delimiter, join, relative, resolve } from "node:path"
import crypto from "node:crypto"

const MAX_TRACE_BYTES = 4 * 1024 * 1024
const TRIM_KEEP_BYTES = 2 * 1024 * 1024
const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g
const URL_CREDS_RE = /(^|[\s'"`({[=,])([a-z][a-z0-9+.-]{0,15}:\/\/[^\s/:@'"`]{0,128}):([^\s/@'"`]+)@([^\s/'"`]+)/gi
const SENSITIVE_KEY_RE = /(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|AUTHORIZATION|COOKIE|DSN)$/i
const QUOTED_HEADER_RE = /(^|[\s=,(])(?:"([A-Za-z0-9_-]{0,40}(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|AUTHORIZATION|COOKIE|DSN))(\s*:\s*)([^"\r\n]+)"|'([A-Za-z0-9_-]{0,40}(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|AUTHORIZATION|COOKIE|DSN))(\s*:\s*)([^'\r\n]+)')/gi
const KV_SECRET_RE = /(^|[\s{,;([`"'.])(["']?)([A-Za-z0-9_-]{0,40}(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|DSN))\2(\s*[:=]\s*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|(\$\{[^}\r\n]{1,256}\}|\[REDACTED:[^\]]+\]|[^\s'"`,;}\]]+))/gi
const LOCAL_GI_LINES = ["trace.jsonl", "trace.meta.json", "flow-server.json", "dashboard-server.json", "*.lock", "*.tmp.*"]

function isExplicitPlaceholder(value) {
  const v = String(value || "").trim()
  if (!v) return true
  if (/^\[REDACTED:[^\]]+\]$/i.test(v)) return true
  if (/^(?:\$\{.*\}|\$\(.*\)|\$[A-Za-z_][A-Za-z0-9_]*|<[^>]*>|\{\{.*\}\}|%[A-Za-z_]+%)$/.test(v)) return true
  return /^(?:change[-_ ]?me|your[-_].*|replace[-_].*|example.*|placeholder.*|dummy.*|redacted|none|null|undefined)$/i.test(v)
}

function redactObj(value, depth = 0) {
  if (value === null || value === undefined) return value
  if (depth > 5) return "[…]"
  if (typeof value === "string") return redactQuick(value, 0)
  if (typeof value !== "object") return value
  if (Array.isArray(value)) return value.slice(0, 40).map((x) => redactObj(x, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = typeof v === "string" && isExplicitPlaceholder(v) ? v : "[REDACTED:secret-field]"
    } else {
      out[k] = redactObj(v, depth + 1)
    }
  }
  return out
}

function redactQuick(text, maxLen = 240) {
  if (text === undefined || text === null) return ""
  let s = typeof text === "string" ? text : JSON.stringify(redactObj(text))
  s = String(s || "")
  s = s.replace(PEM_BLOCK_RE, "[REDACTED:private-key]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED:aws-key]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g, "[REDACTED:github-token]")
    .replace(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:gitlab-token]")
    .replace(/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g, "[REDACTED:stripe-live-key]")
    .replace(/\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:api-key]")
    .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED:google-api-key]")
    .replace(/\bnpm_[A-Za-z0-9]{36}\b/g, "[REDACTED:npm-token]")
    .replace(/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g, "[REDACTED:sendgrid-key]")
    .replace(/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED:slack-token]")
    .replace(/\b((?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{8,})\b/gi, (m, sc, tok) => (isExplicitPlaceholder(tok) ? m : `${sc}[REDACTED:auth]`))
    .replace(URL_CREDS_RE, (m, lead, pre, pass, host) => (isExplicitPlaceholder(pass) ? m : `${lead}${pre}:[REDACTED:url-creds]@${host}`))
    .replace(QUOTED_HEADER_RE, (full, lead, dk, dsep, dv, sk, ssep, sv) => {
      const isDq = dk !== undefined
      const k = isDq ? dk : sk
      const sep = isDq ? dsep : ssep
      const val = isDq ? dv : sv
      if (isExplicitPlaceholder(val)) return full
      const q = isDq ? '"' : "'"
      return `${lead}${q}${k}${sep}[REDACTED:header-secret]${q}`
    })
    .replace(KV_SECRET_RE, (full, lead, kq, key, sep, dq, sq, bare) => {
      const val = dq !== undefined ? dq : (sq !== undefined ? sq : bare)
      if (isExplicitPlaceholder(val)) return full
      const vq = dq !== undefined ? '"' : (sq !== undefined ? "'" : "")
      return `${lead}${kq}${key}${kq}${sep}${vq}[REDACTED:secret]${vq}`
    })
  return maxLen > 0 && s.length > maxLen ? `${s.slice(0, maxLen)}…` : s
}

function appendTrace(project, event) {
  if (process.env.MOSKILLS_NO_TRACE === "1") return
  try {
    const root = resolve(project)
    const realRoot = existsSync(root) ? realpathSync(root) : root
    const dir = join(root, ".moskills")
    if (existsSync(dir)) {
      const dst = lstatSync(dir)
      if (dst.isSymbolicLink() || !dst.isDirectory()) return
      const rel = relative(realRoot, realpathSync(dir))
      if (!rel || rel.startsWith("..")) return
    } else {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
    }
    const gi = join(dir, ".gitignore")
    try {
      if (existsSync(gi)) {
        const gst = lstatSync(gi)
        if (!gst.isSymbolicLink() && gst.isFile()) {
          const cur = readFileSync(gi, "utf8")
          const have = new Set(cur.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
          const missing = LOCAL_GI_LINES.filter((l) => !have.has(l))
          if (missing.length) {
            const pfx = cur.length > 0 && !cur.endsWith("\n") ? "\n" : ""
            const gfd = openSync(gi, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600)
            try { writeFileSync(gfd, `${pfx}${missing.join("\n")}\n`, "utf8") } finally { closeSync(gfd) }
          }
        }
      } else {
        const gfd = openSync(gi, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
        try { writeFileSync(gfd, `${LOCAL_GI_LINES.join("\n")}\n`, "utf8") } finally { closeSync(gfd) }
      }
    } catch {}
    const file = join(dir, "trace.jsonl")
    const lockFile = join(dir, "trace.lock")
    let locked = false
    for (let i = 0; i < 25; i++) {
      try {
        const lfd = openSync(lockFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
        try { writeFileSync(lfd, `${process.pid}\n`, "utf8") } finally { closeSync(lfd) }
        locked = true
        break
      } catch (err) {
        if (err && err.code === "EEXIST") {
          try {
            const lst = lstatSync(lockFile)
            if (!lst.isSymbolicLink() && (Date.now() - lst.mtimeMs) > 5000) { unlinkSync(lockFile); continue }
          } catch {}
          const until = Date.now() + 4
          while (Date.now() < until) {}
          continue
        }
        return
      }
    }
    if (!locked) return
    try {
      if (existsSync(file)) {
        const fst = lstatSync(file)
        if (fst.isSymbolicLink() || !fst.isFile()) return
      }
      const now = new Date().toISOString()
      const record = {
        id: `tr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
        ts: now,
        sessionId: event.sessionId || "opencode",
        parentId: null,
        category: event.category || "agent",
        kind: event.kind || "step",
        status: event.status || "ok",
        what: {
          title: redactQuick(event.title || event.kind || "Step", 140),
          action: redactQuick(event.action || event.kind || "step", 80),
          summary: redactQuick(event.summary || "", 240),
          input: redactQuick(event.input !== undefined ? event.input : "", 480),
          output: redactQuick(event.output !== undefined ? event.output : "", 480),
        },
        where: {
          host: "opencode",
          agent: event.agent || "main",
          project: basename(root) || "project",
          cwd: ".",
          files: (event.files || []).map((f) => {
            const rel = relative(root, resolve(root, f))
            return rel && !rel.startsWith("..") ? rel.replace(/\\/g, "/") : f
          }),
          command: redactQuick(event.command || "", 240),
        },
        when: { startedAt: now, endedAt: now, durationMs: null },
        why: { trigger: event.trigger || "hook", reason: redactQuick(event.reason || "", 240), ruleIds: [] },
      }
      const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600)
      try { writeFileSync(fd, JSON.stringify(record) + "\n", "utf8") } finally { closeSync(fd) }

      try {
        const st = statSync(file)
        if (st.size > MAX_TRACE_BYTES) {
          const start = Math.max(0, st.size - TRIM_KEEP_BYTES)
          const rfd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
          let buf
          try {
            buf = Buffer.alloc(st.size - start)
            readSync(rfd, buf, 0, buf.length, start)
          } finally { closeSync(rfd) }
          const nl = buf.indexOf(0x0a)
          const slice = nl !== -1 ? buf.subarray(nl + 1) : buf
          const tmp = `${file}.tmp.${process.pid}.${Date.now()}`
          const wfd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600)
          try { writeFileSync(wfd, slice) } finally { closeSync(wfd) }
          renameSync(tmp, file)
        }
      } catch {}
    } finally {
      try { unlinkSync(lockFile) } catch {}
    }
  } catch {
    // Trace recording is strictly fail-open.
  }
}

const PREFIX = "moskills:"

function projectDir(ctx) {
  return ctx?.location?.directory || process.cwd()
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function cliPath(ctx) {
  if (process.env.MOSKILLS_CLI) return process.env.MOSKILLS_CLI

  const project = projectDir(ctx)
  const rootFile = join(project, ".claude", "hooks", "moskills-root")
  try {
    const root = readFileSync(rootFile, "utf8").trim()
    if (root) {
      const candidate = join(root, "moskills")
      if (existsSync(candidate)) return candidate
    }
  } catch {
    // No install marker in this project; fall back to PATH.
  }

  const name = process.platform === "win32" ? "moskills.cmd" : "moskills"
  for (const dir of String(process.env.PATH || "").split(delimiter)) {
    if (!dir) continue
    const candidate = resolve(dir, name)
    if (executable(candidate)) return candidate
  }
  return "moskills"
}

function run(ctx, args, input) {
  const result = spawnSync(cliPath(ctx), args, {
    cwd: projectDir(ctx),
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 1024 * 1024,
  })
  if (result.error) return { ok: false, stdout: "", stderr: String(result.error.message || result.error) }
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  }
}

function denyReason(stdout) {
  for (const line of String(stdout || "").split(/\r?\n/).reverse()) {
    const text = line.trim()
    if (!text.startsWith("{")) continue
    try {
      const data = JSON.parse(text)
      const hook = data.hookSpecificOutput || data
      if (hook.permissionDecision === "deny") {
        return hook.permissionDecisionReason || "moskills commit gate denied this commit"
      }
    } catch {
      // Ignore non-JSON output and keep looking.
    }
  }
  return ""
}

function editPaths(input) {
  if (!input || typeof input !== "object") return []
  const found = []
  for (const key of ["file_path", "filePath", "path"]) {
    if (typeof input[key] === "string") found.push(input[key])
  }
  return found
}

function shellCommands(event) {
  if (event.action !== "shell") return []
  const resources = Array.isArray(event.resources) ? event.resources : [event.resources]
  return resources.filter((value) => typeof value === "string" && /\bgit\b/.test(value) && /\bcommit\b/.test(value))
}

export default {
  id: "moskills",
  async setup(ctx) {
    const seen = new Set()

    await ctx.session.hook("context", (event) => {
      const key = event.sessionID || "default"
      if (seen.has(key)) return
      seen.add(key)
      if (seen.size > 100) seen.delete(seen.values().next().value)

      if (process.env.MOSKILLS_NO_CONTEXT !== "1") {
        const context = run(ctx, ["context", "--fenced"], undefined)
        if (context.ok && context.stdout.trim()) {
          event.system.push({ type: "text", text: context.stdout.trim() })
          appendTrace(projectDir(ctx), {
            sessionId: key, category: "hook", kind: "hook.context", status: "ok",
            title: "moskills · context injected", action: "context",
            summary: "Loaded saved plan and active run into OpenCode session",
            trigger: "session.context", reason: "moskills session hook keeps plan in context",
          })
        }
      }

      const notice = run(ctx, ["notice"], undefined)
      if (notice.ok && notice.stdout.trim()) {
        event.system.push({ type: "text", text: notice.stdout.trim() })
      }

      const root = resolve(projectDir(ctx))
      const realRoot = existsSync(root) ? realpathSync(root) : root
      const mdir = join(root, ".moskills")
      let safeMdir = false
      try {
        if (existsSync(mdir)) {
          const dst = lstatSync(mdir)
          const drel = relative(realRoot, realpathSync(mdir))
          safeMdir = !dst.isSymbolicLink() && dst.isDirectory() && Boolean(drel && !drel.startsWith(".."))
        }
      } catch { safeMdir = false }

      if (safeMdir) for (const [fileName, mode] of [["flow-server.json", "trace"], ["dashboard-server.json", "dashboard"]]) {
        try {
          const infoPath = join(mdir, fileName)
          if (!existsSync(infoPath)) continue
          const st = lstatSync(infoPath)
          if (st.isSymbolicLink() || !st.isFile()) continue
          const info = JSON.parse(readFileSync(infoPath, "utf8"))
          if (!info || info.mode !== mode || !Number.isInteger(info.pid) || info.pid <= 1) continue
          if (!Number.isInteger(info.port) || info.port < 1 || info.port > 65535) continue
          process.kill(info.pid, 0)
          const flowUrl = mode === "dashboard" ? `http://127.0.0.1:${info.port}/flow` : `http://127.0.0.1:${info.port}/`
          const dashNote = mode === "dashboard" ? ` (Dashboard: http://127.0.0.1:${info.port}/)` : ""
          event.system.push({
            type: "text",
            text: `moskills Live Flow is running at ${flowUrl}${dashNote}. Share this URL with the user to watch agent & moskills steps live.`,
          })
          break
        } catch {
          // fail open
        }
      }
    })

    await ctx.permission.hook("evaluate", (event) => {
      if (process.env.MOSKILLS_NO_COMMIT_GATE === "1") return
      const commands = shellCommands(event)
      if (!commands.length) return

      const cwd = projectDir(ctx)
      for (const command of commands) {
        const result = run(ctx, ["commit-gate"], { tool_input: { command, cwd }, cwd })
        if (!result.ok && result.status !== 2) continue
        const reason = denyReason(result.stdout)
        if (reason) {
          event.effect = "deny"
          event.message = reason
          appendTrace(cwd, {
            sessionId: event.sessionID || "opencode", category: "gate", kind: "gate.commit", status: "blocked",
            title: "Gate · commit-gate DENIED", action: "commit-gate",
            summary: reason, command, trigger: "permission.evaluate", reason,
          })
          return
        }
        appendTrace(cwd, {
          sessionId: event.sessionID || "opencode", category: "gate", kind: "gate.commit", status: "ok",
          title: "Gate · commit-gate allowed", action: "commit-gate",
          summary: "All staged files have valid proof", command,
          trigger: "permission.evaluate", reason: "Verified run proof before git commit",
        })
      }
    })

    await ctx.tool.hook("execute.after", (event) => {
      const cwd = projectDir(ctx)
      const files = editPaths(event.input)
      const rawCmd = event.input && typeof event.input === "object" ? String(event.input.command || "") : ""
      // Redact full command BEFORE truncating for title so partial credentials never leak.
      const safeCmd = rawCmd ? redactQuick(rawCmd, 0) : ""
      const failed = event.status && event.status !== "completed"
      const target = safeCmd ? safeCmd.split(/\r?\n/)[0].slice(0, 64) : (files[0] ? basename(files[0]) : "")
      appendTrace(cwd, {
        sessionId: event.sessionID || "opencode",
        category: event.tool === "skill" ? "skill" : "agent",
        kind: safeCmd ? "tool.bash" : (files.length ? "tool.edit" : "tool.call"),
        status: failed ? "failed" : "ok",
        title: target ? `${event.tool || "tool"} · ${target}` : String(event.tool || "tool"),
        action: String(event.tool || "tool"),
        summary: safeCmd || (files[0] ? `Target: ${files[0]}` : `Executed ${event.tool || "tool"}`),
        files,
        command: safeCmd,
        trigger: "tool.execute.after",
        reason: failed ? `OpenCode tool ${event.tool} failed` : `OpenCode executed ${event.tool}`,
      })

      if (process.env.MOSKILLS_NO_VISUAL_GATE === "1") return
      if (event.status !== "completed") return
      if (!["edit", "write", "patch", "apply_patch"].includes(event.tool)) return

      for (const filePath of files) {
        run(ctx, ["visual-flag"], { tool_input: { file_path: filePath, cwd }, cwd })
      }
    })
  },
}
