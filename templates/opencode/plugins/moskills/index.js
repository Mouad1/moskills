// moskills OpenCode V2 plugin. Installed to .opencode/plugins/moskills/index.js.
// The plugin is a soft gate: it reuses the moskills CLI and never replaces the
// host-independent Git pre-commit hook.
import { spawnSync } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { delimiter, join, resolve } from "node:path"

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
        const context = run(ctx, ["context"], undefined)
        if (context.ok && context.stdout.trim()) {
          event.system.push({ type: "text", text: context.stdout.trim() })
        }
      }

      const notice = run(ctx, ["notice"], undefined)
      if (notice.ok && notice.stdout.trim()) {
        event.system.push({ type: "text", text: notice.stdout.trim() })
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
          return
        }
      }
    })

    await ctx.tool.hook("execute.after", (event) => {
      if (process.env.MOSKILLS_NO_VISUAL_GATE === "1") return
      if (event.status !== "completed") return
      if (!["edit", "write", "patch", "apply_patch"].includes(event.tool)) return

      const cwd = projectDir(ctx)
      for (const filePath of editPaths(event.input)) {
        run(ctx, ["visual-flag"], { tool_input: { file_path: filePath, cwd }, cwd })
      }
    })
  },
}
