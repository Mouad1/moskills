'use strict';
// Antigravity hooks.json adapter tests: verifies exact Antigravity hook I/O
// contracts (SessionStart, PreInvocation, PreToolUse, PostToolUse) and fail-open rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const hookScript = path.join(root, 'templates/antigravity/hooks/moskills-hook.cjs');
const hooksJsonPath = path.join(root, 'templates/antigravity/hooks.json');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-antigravity-hook-'));
const stub = path.join(scratch, 'moskills');
const log = path.join(scratch, 'calls.log');
const visualLog = path.join(scratch, 'visual.log');

fs.writeFileSync(stub, `#!/bin/sh
printf '%s\\n' "$1" >> "$MOCK_LOG"
case "$1" in
  context) printf '%s\\n' 'CONTEXT NOTE' ;;
  notice) [ "\${MOCK_NOTICE:-0}" = 1 ] && printf '%s\\n' 'NOTICE NOTE' ;;
  commit-gate)
    cat >/dev/null
    if [ "\${MOCK_DENY:-0}" = 1 ]; then
      printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"missing proof"}}'
      exit 2
    fi
    if [ "\${MOCK_BAD_JSON:-0}" = 1 ]; then
      printf '%s\\n' '{"permissionDecision":"deny"'
    fi
    ;;
  visual-flag)
    cat >> "$MOCK_VISUAL_LOG"
    printf '\\n' >> "$MOCK_VISUAL_LOG"
    ;;
esac
exit 0
`);
fs.chmodSync(stub, 0o755);
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function runHook(event, payload, extraEnv = {}) {
  fs.writeFileSync(log, '');
  fs.writeFileSync(visualLog, '');
  const env = {
    ...process.env,
    MOSKILLS_CLI: stub,
    MOCK_LOG: log,
    MOCK_VISUAL_LOG: visualLog,
    ...extraEnv,
  };
  for (const k of ['MOCK_NOTICE', 'MOCK_DENY', 'MOCK_BAD_JSON', 'MOSKILLS_NO_CONTEXT',
    'MOSKILLS_NO_COMMIT_GATE', 'MOSKILLS_NO_VISUAL_GATE']) {
    if (!(k in extraEnv)) delete env[k];
  }
  const res = spawnSync(process.execPath, [hookScript, event], {
    cwd: scratch,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env,
  });
  assert.equal(res.status, 0, `Antigravity hook must exit 0 (stderr: ${res.stderr})`);
  return JSON.parse(res.stdout.trim());
}

test('hooks.json matches Antigravity schema for all four lifecycle events', () => {
  const cfg = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8'));
  assert.ok(cfg.moskills, 'named hook key moskills');
  assert.ok(Array.isArray(cfg.moskills.SessionStart) && cfg.moskills.SessionStart[0].type === 'command');
  assert.ok(Array.isArray(cfg.moskills.PreInvocation) && cfg.moskills.PreInvocation[0].type === 'command');
  assert.equal(cfg.moskills.PreToolUse[0].matcher, 'run_command');
  assert.match(cfg.moskills.PostToolUse[0].matcher, /edit_file/);
  assert.match(cfg.moskills.PostToolUse[0].matcher, /write_file/);
});

test('SessionStart injects context and notice as Antigravity systemMessage steps', () => {
  const out = runHook('session-start', { cwd: scratch }, { MOCK_NOTICE: '1' });
  assert.deepEqual(out, {
    injectSteps: [
      { systemMessage: { systemMessage: 'CONTEXT NOTE' } },
      { systemMessage: { systemMessage: 'NOTICE NOTE' } },
    ],
  });
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['context', 'notice']);
});

test('PreInvocation injects context and respects MOSKILLS_NO_CONTEXT', () => {
  const out = runHook('pre-invocation', { cwd: scratch });
  assert.deepEqual(out, { injectSteps: [{ systemMessage: { systemMessage: 'CONTEXT NOTE' } }] });

  const quiet = runHook('pre-invocation', { cwd: scratch }, { MOSKILLS_NO_CONTEXT: '1' });
  assert.deepEqual(quiet, {});
  assert.equal(fs.readFileSync(log, 'utf8'), '');
});

test('PreToolUse denies git commit with exit 0 and Antigravity decision JSON, fails open otherwise', () => {
  const denied = runHook('pre-tool-use', {
    cwd: scratch,
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m "ship"' } },
  }, { MOCK_DENY: '1' });
  assert.deepEqual(denied, { decision: 'deny', reason: 'missing proof' });

  const allowed = runHook('pre-tool-use', {
    cwd: scratch,
    toolCall: { name: 'run_command', args: { CommandLine: 'git status' } },
  }, { MOCK_DENY: '1' });
  assert.deepEqual(allowed, { decision: 'allow' });
  assert.equal(fs.readFileSync(log, 'utf8'), '');

  const badJson = runHook('pre-tool-use', {
    cwd: scratch,
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m "ship"' } },
  }, { MOCK_BAD_JSON: '1' });
  assert.deepEqual(badJson, { decision: 'allow' });

  const missingCli = runHook('pre-tool-use', {
    cwd: scratch,
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m "ship"' } },
  }, { MOSKILLS_CLI: path.join(scratch, 'missing-cli') });
  assert.deepEqual(missingCli, { decision: 'allow' });

  const skipped = runHook('pre-tool-use', {
    cwd: scratch,
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m "ship"' } },
  }, { MOCK_DENY: '1', MOSKILLS_NO_COMMIT_GATE: '1' });
  assert.deepEqual(skipped, { decision: 'allow' });
});

test('PostToolUse forwards edited file paths to visual-flag and skips errors or skip flag', () => {
  const out = runHook('post-tool-use', {
    cwd: scratch,
    toolCall: { name: 'edit_file', args: { Path: 'src/App.tsx' } },
  });
  assert.deepEqual(out, {});
  const calls = fs.readFileSync(visualLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tool_input.file_path, 'src/App.tsx');

  runHook('post-tool-use', {
    cwd: scratch,
    error: 'exit status 1',
    toolCall: { name: 'edit_file', args: { Path: 'src/Broken.tsx' } },
  });
  assert.equal(fs.readFileSync(visualLog, 'utf8'), '');

  runHook('post-tool-use', {
    cwd: scratch,
    toolCall: { name: 'write_file', args: { Path: 'src/App.tsx' } },
  }, { MOSKILLS_NO_VISUAL_GATE: '1' });
  assert.equal(fs.readFileSync(visualLog, 'utf8'), '');
});
