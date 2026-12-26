#!/usr/bin/env node
'use strict';
// moskills Antigravity hook adapter. Installed to .agents/hooks/moskills-hook.cjs.
// Reuses the installed moskills CLI for SessionStart, PreInvocation, PreToolUse,
// and PostToolUse; never replaces the host-independent Git pre-commit hook.
// Fails open on missing CLI or bad JSON (per Antigravity hooks.json contract).
const { spawnSync } = require('node:child_process');
const { accessSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } = require('node:fs');
const { basename, delimiter, join, relative, resolve } = require('node:path');
const crypto = require('node:crypto');

const MAX_TRACE_BYTES = 4 * 1024 * 1024;
const TRIM_KEEP_BYTES = 2 * 1024 * 1024;
const PEM_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const URL_CREDS_RE = /(^|[\s'"`({[=,])([a-z][a-z0-9+.-]{0,15}:\/\/[^\s/:@'"`]{0,128}):([^\s/@'"`]+)@([^\s/'"`]+)/gi;
const SENSITIVE_KEY_RE = /(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|AUTHORIZATION|COOKIE|DSN)$/i;
const QUOTED_HEADER_RE = /(^|[\s=,(])(?:"([A-Za-z0-9_-]{0,40}(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|AUTHORIZATION|COOKIE|DSN))(\s*:\s*)([^"\r\n]+)"|'([A-Za-z0-9_-]{0,40}(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|AUTHORIZATION|COOKIE|DSN))(\s*:\s*)([^'\r\n]+)')/gi;
const KV_SECRET_RE = /(^|[\s{,;([`"'.])(["']?)([A-Za-z0-9_-]{0,40}(?:SECRET(?:[_-]?KEY)?|TOKEN|PASSWORD|PASSWD|PASS|PWD|API[_-]?KEY|PRIVATE[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?KEY|CREDENTIALS?|DSN))\2(\s*[:=]\s*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|(\$\{[^}\r\n]{1,256}\}|\[REDACTED:[^\]]+\]|[^\s'"`,;}\]]+))/gi;
const LOCAL_GI_LINES = ['trace.jsonl', 'trace.meta.json', 'flow-server.json', 'dashboard-server.json', '*.lock', '*.tmp.*'];

function isExplicitPlaceholder(value) {
  const v = String(value || '').trim();
  if (!v) return true;
  if (/^\[REDACTED:[^\]]+\]$/i.test(v)) return true;
  if (/^(?:\$\{.*\}|\$\(.*\)|\$[A-Za-z_][A-Za-z0-9_]*|<[^>]*>|\{\{.*\}\}|%[A-Za-z_]+%)$/.test(v)) return true;
  return /^(?:change[-_ ]?me|your[-_].*|replace[-_].*|example.*|placeholder.*|dummy.*|redacted|none|null|undefined)$/i.test(v);
}

function redactObj(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[…]';
  if (typeof value === 'string') return redactQuick(value, 0);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 40).map((x) => redactObj(x, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = typeof v === 'string' && isExplicitPlaceholder(v) ? v : '[REDACTED:secret-field]';
    } else {
      out[k] = redactObj(v, depth + 1);
    }
  }
  return out;
}

function redactQuick(text, maxLen = 240) {
  if (text === undefined || text === null) return '';
  let s = typeof text === 'string' ? text : JSON.stringify(redactObj(text));
  s = String(s || '');
  s = s.replace(PEM_BLOCK_RE, '[REDACTED:private-key]')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/g, '[REDACTED:github-token]')
    .replace(/\bglpat-[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:gitlab-token]')
    .replace(/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g, '[REDACTED:stripe-live-key]')
    .replace(/\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:api-key]')
    .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:google-api-key]')
    .replace(/\bnpm_[A-Za-z0-9]{36}\b/g, '[REDACTED:npm-token]')
    .replace(/\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/g, '[REDACTED:sendgrid-key]')
    .replace(/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED:slack-token]')
    .replace(/\b((?:Bearer|Basic)\s+)([A-Za-z0-9._~+/=-]{8,})\b/gi, (m, sc, tok) => (isExplicitPlaceholder(tok) ? m : `${sc}[REDACTED:auth]`))
    .replace(URL_CREDS_RE, (m, lead, pre, pass, host) => (isExplicitPlaceholder(pass) ? m : `${lead}${pre}:[REDACTED:url-creds]@${host}`))
    .replace(QUOTED_HEADER_RE, (full, lead, dk, dsep, dv, sk, ssep, sv) => {
      const isDq = dk !== undefined;
      const k = isDq ? dk : sk;
      const sep = isDq ? dsep : ssep;
      const val = isDq ? dv : sv;
      if (isExplicitPlaceholder(val)) return full;
      const q = isDq ? '"' : "'";
      return `${lead}${q}${k}${sep}[REDACTED:header-secret]${q}`;
    })
    .replace(KV_SECRET_RE, (full, lead, kq, key, sep, dq, sq, bare) => {
      const val = dq !== undefined ? dq : (sq !== undefined ? sq : bare);
      if (isExplicitPlaceholder(val)) return full;
      const vq = dq !== undefined ? '"' : (sq !== undefined ? "'" : '');
      return `${lead}${kq}${key}${kq}${sep}${vq}[REDACTED:secret]${vq}`;
    });
  return maxLen > 0 && s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

function appendTrace(project, event) {
  if (process.env.MOSKILLS_NO_TRACE === '1') return;
  try {
    const root = resolve(project);
    const realRoot = existsSync(root) ? realpathSync(root) : root;
    const dir = join(root, '.moskills');
    if (existsSync(dir)) {
      const dst = lstatSync(dir);
      if (dst.isSymbolicLink() || !dst.isDirectory()) return;
      const rel = relative(realRoot, realpathSync(dir));
      if (!rel || rel.startsWith('..')) return;
    } else {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const gi = join(dir, '.gitignore');
    try {
      if (existsSync(gi)) {
        const gst = lstatSync(gi);
        if (!gst.isSymbolicLink() && gst.isFile()) {
          const cur = readFileSync(gi, 'utf8');
          const have = new Set(cur.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
          const missing = LOCAL_GI_LINES.filter((l) => !have.has(l));
          if (missing.length) {
            const pfx = cur.length > 0 && !cur.endsWith('\n') ? '\n' : '';
            const gfd = openSync(gi, constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600);
            try { writeFileSync(gfd, `${pfx}${missing.join('\n')}\n`, 'utf8'); } finally { closeSync(gfd); }
          }
        }
      } else {
        const gfd = openSync(gi, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
        try { writeFileSync(gfd, `${LOCAL_GI_LINES.join('\n')}\n`, 'utf8'); } finally { closeSync(gfd); }
      }
    } catch {}
    const file = join(dir, 'trace.jsonl');
    const lockFile = join(dir, 'trace.lock');
    let locked = false;
    for (let i = 0; i < 25; i++) {
      try {
        const lfd = openSync(lockFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
        try { writeFileSync(lfd, `${process.pid}\n`, 'utf8'); } finally { closeSync(lfd); }
        locked = true;
        break;
      } catch (err) {
        if (err && err.code === 'EEXIST') {
          try {
            const lst = lstatSync(lockFile);
            if (!lst.isSymbolicLink() && (Date.now() - lst.mtimeMs) > 5000) { unlinkSync(lockFile); continue; }
          } catch {}
          const until = Date.now() + 4;
          while (Date.now() < until) {}
          continue;
        }
        return;
      }
    }
    if (!locked) return;
    try {
      if (existsSync(file)) {
        const fst = lstatSync(file);
        if (fst.isSymbolicLink() || !fst.isFile()) return;
      }
      const now = new Date().toISOString();
      const record = {
        id: `tr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
        ts: now,
        sessionId: event.sessionId || 'antigravity',
        parentId: null,
        toolCallId: event.toolCallId || null,
        phase: event.phase || null,
        category: event.category || 'agent',
        kind: event.kind || 'step',
        status: event.status || 'ok',
        what: {
          title: redactQuick(event.title || event.kind || 'Step', 140),
          action: redactQuick(event.action || event.kind || 'step', 80),
          summary: redactQuick(event.summary || '', 240),
          input: redactQuick(event.input !== undefined ? event.input : '', 480),
          output: redactQuick(event.output !== undefined ? event.output : '', 480),
        },
        where: {
          host: 'antigravity',
          agent: event.agent || 'main',
          project: basename(root) || 'project',
          cwd: '.',
          files: (event.files || []).map((f) => {
            const rel = relative(root, resolve(root, f));
            return rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : f;
          }),
          command: redactQuick(event.command || '', 240),
        },
        when: { startedAt: now, endedAt: event.status === 'running' ? null : now, durationMs: null },
        why: { trigger: event.trigger || 'hook', reason: redactQuick(event.reason || '', 240), ruleIds: [] },
      };
      const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600);
      try { writeFileSync(fd, JSON.stringify(record) + '\n', 'utf8'); } finally { closeSync(fd); }

      try {
        const st = statSync(file);
        if (st.size > MAX_TRACE_BYTES) {
          const start = Math.max(0, st.size - TRIM_KEEP_BYTES);
          const rfd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
          let buf;
          try {
            buf = Buffer.alloc(st.size - start);
            readSync(rfd, buf, 0, buf.length, start);
          } finally { closeSync(rfd); }
          const nl = buf.indexOf(0x0a);
          const slice = nl !== -1 ? buf.subarray(nl + 1) : buf;
          const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
          const wfd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
          try { writeFileSync(wfd, slice); } finally { closeSync(wfd); }
          renameSync(tmp, file);
        }
      } catch {}
    } finally {
      try { unlinkSync(lockFile); } catch {}
    }
  } catch {
    // Trace recording is strictly fail-open.
  }
}

function projectDir(payload) {
  if (payload && typeof payload.cwd === 'string' && payload.cwd) return payload.cwd;
  if (payload && Array.isArray(payload.workspacePaths) && typeof payload.workspacePaths[0] === 'string' && payload.workspacePaths[0]) {
    return payload.workspacePaths[0];
  }
  return resolve(__dirname, '..', '..');
}

function executable(p) {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function cliPath(project) {
  if (process.env.MOSKILLS_CLI) return process.env.MOSKILLS_CLI;

  const rootFile = join(project, '.claude', 'hooks', 'moskills-root');
  try {
    const root = readFileSync(rootFile, 'utf8').trim();
    if (root) {
      const candidate = join(root, 'moskills');
      if (existsSync(candidate)) return candidate;
    }
  } catch {
    // No install marker in this project; fall back to PATH.
  }

  const name = process.platform === 'win32' ? 'moskills.cmd' : 'moskills';
  for (const dir of String(process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    const candidate = resolve(dir, name);
    if (executable(candidate)) return candidate;
  }
  return 'moskills';
}

function runCli(project, args, input) {
  const result = spawnSync(cliPath(project), args, {
    cwd: project,
    input: input === undefined ? undefined : JSON.stringify(input),
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 1024 * 1024,
  });
  if (result.error) return { ok: false, status: -1, stdout: '', stderr: String(result.error.message || result.error) };
  return {
    ok: result.status === 0,
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function denyReason(stdout) {
  for (const line of String(stdout || '').split(/\r?\n/).reverse()) {
    const text = line.trim();
    if (!text.startsWith('{')) continue;
    try {
      const data = JSON.parse(text);
      const hook = data.hookSpecificOutput || data;
      if (hook.permissionDecision === 'deny') {
        return hook.permissionDecisionReason || 'moskills commit gate denied this commit';
      }
    } catch {
      // Ignore non-JSON output and keep looking.
    }
  }
  return '';
}

function injectSteps(messages) {
  const clean = messages.map((m) => String(m || '').trim()).filter(Boolean);
  if (!clean.length) return {};
  return {
    injectSteps: clean.map((text) => ({ systemMessage: { systemMessage: text } })),
  };
}

function liveFlowMessage(project) {
  const root = resolve(project);
  const realRoot = existsSync(root) ? realpathSync(root) : root;
  const moskillsDir = join(root, '.moskills');
  try {
    if (!existsSync(moskillsDir)) return '';
    const dst = lstatSync(moskillsDir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return '';
    const drel = relative(realRoot, realpathSync(moskillsDir));
    if (!drel || drel.startsWith('..')) return '';
  } catch { return ''; }

  for (const [fileName, mode] of [['flow-server.json', 'trace'], ['dashboard-server.json', 'dashboard']]) {
    try {
      const file = join(moskillsDir, fileName);
      if (!existsSync(file)) continue;
      const st = lstatSync(file);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (!data || data.mode !== mode || !Number.isInteger(data.pid) || data.pid <= 1) continue;
      if (!Number.isInteger(data.port) || data.port < 1 || data.port > 65535) continue;
      process.kill(data.pid, 0);
      const flowUrl = mode === 'dashboard' ? `http://127.0.0.1:${data.port}/flow` : `http://127.0.0.1:${data.port}/`;
      const dashNote = mode === 'dashboard' ? ` (Dashboard: http://127.0.0.1:${data.port}/)` : '';
      return `moskills Live Flow is running at ${flowUrl}${dashNote}. Share this URL with the user to watch agent & moskills steps live.`;
    } catch {
      // ignore invalid/stale metadata
    }
  }
  return '';
}

function handleSessionStart(payload) {
  const project = projectDir(payload);
  const sid = payload.conversationId || payload.sessionId || 'antigravity';
  appendTrace(project, {
    sessionId: sid, category: 'hook', kind: 'session.start', status: 'info',
    title: 'Session started (antigravity)', action: 'SessionStart',
    summary: 'Antigravity session initialized', trigger: 'SessionStart',
    reason: 'Antigravity SessionStart hook triggered',
  });
  const messages = [];
  if (process.env.MOSKILLS_NO_CONTEXT !== '1') {
    const ctx = runCli(project, ['context', '--fenced', '--target', project]);
    if (ctx.ok && ctx.stdout.trim()) {
      messages.push(ctx.stdout.trim());
      appendTrace(project, {
        sessionId: sid, category: 'hook', kind: 'hook.context', status: 'ok',
        title: 'moskills · context injected', action: 'context',
        summary: 'Injected saved plan and active run context', trigger: 'SessionStart',
        reason: 'moskills keeps scope and next step loaded at session start',
      });
    }
  }
  const notice = runCli(project, ['notice', '--target', project]);
  if (notice.ok && notice.stdout.trim()) messages.push(notice.stdout.trim());
  const flowMsg = liveFlowMessage(project);
  if (flowMsg) messages.push(flowMsg);
  return injectSteps(messages);
}

function handlePreInvocation(payload) {
  if (process.env.MOSKILLS_NO_CONTEXT === '1') return {};
  const project = projectDir(payload);
  const sid = payload.conversationId || payload.sessionId || 'antigravity';
  const ctx = runCli(project, ['context', '--fenced', '--target', project]);
  if (ctx.ok && ctx.stdout.trim()) {
    appendTrace(project, {
      sessionId: sid, category: 'hook', kind: 'hook.context', status: 'ok',
      title: 'moskills · context refreshed', action: 'PreInvocation',
      summary: 'Re-injected saved plan and active run before agent turn', trigger: 'PreInvocation',
      reason: 'moskills PreInvocation hook keeps active plan fresh',
    });
    return injectSteps([ctx.stdout.trim()]);
  }
  return {};
}

function commandFromPayload(payload) {
  const args = payload && payload.toolCall && payload.toolCall.args;
  if (!args || typeof args !== 'object') return '';
  for (const key of ['CommandLine', 'commandLine', 'command']) {
    if (typeof args[key] === 'string' && args[key].trim()) return args[key];
  }
  return '';
}

function handlePreToolUse(payload) {
  if (process.env.MOSKILLS_NO_COMMIT_GATE === '1') return { decision: 'allow' };
  const command = commandFromPayload(payload);
  if (!command || !/\bgit\b/.test(command) || !/\bcommit\b/.test(command)) {
    return { decision: 'allow' };
  }
  const project = projectDir(payload);
  const res = runCli(project, ['commit-gate'], { tool_input: { command, cwd: project }, cwd: project });
  if (!res.ok && res.status !== 2) return { decision: 'allow' };
  const reason = denyReason(res.stdout);
  if (reason) return { decision: 'deny', reason };
  return { decision: 'allow' };
}

function editPathsFromPayload(payload) {
  const args = payload && payload.toolCall && payload.toolCall.args;
  if (!args || typeof args !== 'object') return [];
  const found = [];
  for (const key of ['Path', 'TargetFile', 'file_path', 'filePath', 'path']) {
    if (typeof args[key] === 'string' && args[key].trim()) found.push(args[key]);
  }
  return found;
}

function handlePostToolUse(payload) {
  if (process.env.MOSKILLS_NO_VISUAL_GATE === '1') return {};
  if (payload && payload.error) return {};
  const project = projectDir(payload);
  for (const filePath of editPathsFromPayload(payload)) {
    runCli(project, ['visual-flag'], { tool_input: { file_path: filePath, cwd: project }, cwd: project });
  }
  return {};
}

function summarizeEditInput(args, files, project) {
  const a = (args && typeof args === 'object') ? args : {};
  const rawFile = files[0] || '';
  const rel = rawFile ? relative(project, resolve(project, rawFile)) : '';
  const out = { file: rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : rawFile };
  for (const key of ['Content', 'CodeContent', 'content', 'Replacement', 'new_string']) {
    if (typeof a[key] === 'string') out.bytes = a[key].length;
  }
  if (Array.isArray(a.Edits)) out.editCount = a.Edits.length;
  return out;
}

function traceToolEvent(payload, phase) {
  const project = projectDir(payload);
  const sid = payload.conversationId || payload.sessionId || 'antigravity';
  const tc = (payload && payload.toolCall) || {};
  const name = String(tc.name || 'tool');
  const command = commandFromPayload(payload);
  const files = editPathsFromPayload(payload);
  const hasErr = Boolean(payload && payload.error);
  const isSubagent = name === 'invoke_subagent' || name === 'delegate_task';
  const isEdit = /edit|write|replace|patch|create/i.test(name);
  const isRead = /read|grep|glob|find|search|view|list/i.test(name);
  const kind = command ? 'tool.bash' : (isEdit ? 'tool.edit' : (isRead ? 'tool.read' : (isSubagent ? 'agent.subagent' : 'tool.call')));
  // Redact full command BEFORE truncating for title so partial credentials never leak.
  const safeCmd = command ? redactQuick(command, 0) : '';
  const target = safeCmd ? safeCmd.split(/\r?\n/)[0].slice(0, 64) : (files[0] ? basename(files[0]) : '');
  // Never store raw file contents for edits; pass structured args object to redactQuick (not raw JSON.stringify).
  const safeInput = isEdit ? summarizeEditInput(tc.args, files, project) : (safeCmd || (tc.args && typeof tc.args === 'object' ? tc.args : ''));
  appendTrace(project, {
    sessionId: sid,
    toolCallId: tc.id || null,
    phase,
    category: 'agent',
    kind,
    status: phase === 'start' ? 'running' : (hasErr ? 'failed' : 'ok'),
    title: target ? `${name} · ${target}` : name,
    action: name,
    summary: safeCmd || (files[0] ? `Target: ${files[0]}` : `Tool ${name}`),
    input: safeInput,
    output: phase === 'end' ? (payload.error ? String(payload.error) : '') : '',
    files,
    command: safeCmd,
    trigger: phase === 'start' ? 'PreToolUse' : 'PostToolUse',
    reason: phase === 'start' ? `Agent started ${name}` : (hasErr ? `${name} failed` : `Agent finished ${name}`),
  });
}

function dispatch(event, raw) {
  let payload = {};
  if (raw && raw.trim()) {
    try { payload = JSON.parse(raw); } catch { payload = {}; }
  }
  if (event === 'session-start') return handleSessionStart(payload);
  if (event === 'pre-invocation') return handlePreInvocation(payload);
  if (event === 'pre-tool-use') return handlePreToolUse(payload);
  if (event === 'post-tool-use') return handlePostToolUse(payload);
  if (event === 'trace-pre-tool-use') { traceToolEvent(payload, 'start'); return {}; }
  if (event === 'trace-post-tool-use') { traceToolEvent(payload, 'end'); return {}; }
  return {};
}

if (require.main === module) {
  const event = process.argv[2] || '';
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { raw += chunk; });
  process.stdin.on('end', () => {
    let out = {};
    try { out = dispatch(event, raw); } catch { out = event === 'pre-tool-use' ? { decision: 'allow' } : {}; }
    process.stdout.write(JSON.stringify(out) + '\n');
    process.exit(0);
  });
}

module.exports = { dispatch, handleSessionStart, handlePreInvocation, handlePreToolUse, handlePostToolUse };
