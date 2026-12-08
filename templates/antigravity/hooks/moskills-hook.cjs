#!/usr/bin/env node
'use strict';
// moskills Antigravity hook adapter. Installed to .agents/hooks/moskills-hook.cjs.
// Reuses the installed moskills CLI for SessionStart, PreInvocation, PreToolUse,
// and PostToolUse; never replaces the host-independent Git pre-commit hook.
// Fails open on missing CLI or bad JSON (per Antigravity hooks.json contract).
const { spawnSync } = require('node:child_process');
const { accessSync, constants, existsSync, readFileSync } = require('node:fs');
const { delimiter, join, resolve } = require('node:path');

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

function handleSessionStart(payload) {
  const project = projectDir(payload);
  const messages = [];
  if (process.env.MOSKILLS_NO_CONTEXT !== '1') {
    const ctx = runCli(project, ['context', '--target', project]);
    if (ctx.ok && ctx.stdout.trim()) messages.push(ctx.stdout.trim());
  }
  const notice = runCli(project, ['notice', '--target', project]);
  if (notice.ok && notice.stdout.trim()) messages.push(notice.stdout.trim());
  return injectSteps(messages);
}

function handlePreInvocation(payload) {
  if (process.env.MOSKILLS_NO_CONTEXT === '1') return {};
  const project = projectDir(payload);
  const ctx = runCli(project, ['context', '--target', project]);
  if (ctx.ok && ctx.stdout.trim()) return injectSteps([ctx.stdout.trim()]);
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

function dispatch(event, raw) {
  let payload = {};
  if (raw && raw.trim()) {
    try { payload = JSON.parse(raw); } catch { payload = {}; }
  }
  if (event === 'session-start') return handleSessionStart(payload);
  if (event === 'pre-invocation') return handlePreInvocation(payload);
  if (event === 'pre-tool-use') return handlePreToolUse(payload);
  if (event === 'post-tool-use') return handlePostToolUse(payload);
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
