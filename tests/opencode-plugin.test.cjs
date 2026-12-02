'use strict';
// The OpenCode V2 plugin is a soft gate in front of the same CLI that Claude
// Code and the Git pre-commit hook use. These tests load the shipped plugin
// with a stub CLI and check both the hook wiring and the fail-open rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const pluginSource = path.join(root, 'templates/opencode/plugins/moskills/index.js');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills opencode plugin '));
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

function hooks() {
  const calls = {};
  return {
    calls,
    ctx: {
      location: { directory: scratch },
      session: { hook: (name, fn) => { calls.session = { name, fn }; return Promise.resolve(); } },
      permission: { hook: (name, fn) => { calls.permission = { name, fn }; return Promise.resolve(); } },
      tool: { hook: (name, fn) => { calls.tool = { name, fn }; return Promise.resolve(); } },
    },
  };
}

async function load() {
  const copy = path.join(scratch, `plugin-${Math.random().toString(16).slice(2)}.mjs`);
  fs.copyFileSync(pluginSource, copy);
  const mod = await import(pathToFileURL(copy).href + `?v=${Date.now()}`);
  const env = { MOSKILLS_CLI: stub, MOCK_LOG: log, MOCK_VISUAL_LOG: visualLog };
  for (const key of ['MOCK_NOTICE', 'MOCK_DENY', 'MOCK_BAD_JSON', 'MOSKILLS_NO_CONTEXT',
    'MOSKILLS_NO_COMMIT_GATE', 'MOSKILLS_NO_VISUAL_GATE']) delete process.env[key];
  Object.assign(process.env, env);
  const state = hooks();
  await mod.default.setup(state.ctx);
  return state;
}

function reset() {
  fs.writeFileSync(log, '');
  fs.writeFileSync(visualLog, '');
}

test('registers context, permission and edit hooks', async () => {
  const state = await load();
  assert.equal(state.calls.session.name, 'context');
  assert.equal(state.calls.permission.name, 'evaluate');
  assert.equal(state.calls.tool.name, 'execute.after');
});

test('adds saved context and notice once per session', async () => {
  reset();
  const state = await load();
  process.env.MOCK_NOTICE = '1';
  const event = { sessionID: 'ses_one', system: [] };
  state.calls.session.fn(event);
  state.calls.session.fn(event);
  assert.deepEqual(event.system.map(part => part.text), ['CONTEXT NOTE', 'NOTICE NOTE']);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['context', 'notice']);
});

test('context stays quiet when the CLI has nothing to add', async () => {
  reset();
  const state = await load();
  process.env.MOSKILLS_NO_CONTEXT = '1';
  const event = { sessionID: 'ses_quiet', system: [] };
  state.calls.session.fn(event);
  assert.deepEqual(event.system, []);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['notice']);
});

test('denies a git commit only when the CLI returns deny JSON', async () => {
  reset();
  const state = await load();
  process.env.MOCK_DENY = '1';
  const event = { action: 'shell', resources: ['git commit -m "ship"'], effect: 'allow' };
  state.calls.permission.fn(event);
  assert.equal(event.effect, 'deny');
  assert.equal(event.message, 'missing proof');

  const bad = { action: 'shell', resources: ['git commit -m "ship"'], effect: 'allow' };
  delete process.env.MOCK_DENY;
  process.env.MOCK_BAD_JSON = '1';
  state.calls.permission.fn(bad);
  assert.equal(bad.effect, 'allow');
});

test('permission failures and unrelated shell commands fail open', async () => {
  reset();
  const state = await load();
  const read = { action: 'read', resources: ['README.md'], effect: 'allow' };
  state.calls.permission.fn(read);
  assert.equal(read.effect, 'allow');

  process.env.MOSKILLS_CLI = path.join(scratch, 'does-not-exist');
  const commit = { action: 'shell', resources: ['git commit -m x'], effect: 'allow' };
  state.calls.permission.fn(commit);
  assert.equal(commit.effect, 'allow');
  assert.equal(fs.readFileSync(log, 'utf8'), '');
});

test('flags UI edits after a successful edit but not reads or failures', async () => {
  reset();
  const state = await load();
  state.calls.tool.fn({ tool: 'edit', status: 'completed', input: { file_path: 'src/App.tsx' } });
  state.calls.tool.fn({ tool: 'write', status: 'completed', input: { path: 'src/View.svelte' } });
  state.calls.tool.fn({ tool: 'read', status: 'completed', input: { path: 'src/App.tsx' } });
  state.calls.tool.fn({ tool: 'edit', status: 'error', input: { file_path: 'src/Broken.tsx' } });
  const calls = fs.readFileSync(visualLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].tool_input.file_path, 'src/App.tsx');
  assert.equal(calls[1].tool_input.file_path, 'src/View.svelte');
  assert.equal(calls[0].tool_input.cwd, scratch);
});

test('the skip flags keep every plugin hook quiet', async () => {
  reset();
  const state = await load();
  process.env.MOSKILLS_NO_CONTEXT = '1';
  process.env.MOSKILLS_NO_COMMIT_GATE = '1';
  process.env.MOSKILLS_NO_VISUAL_GATE = '1';
  const context = { sessionID: 'ses_skip', system: [] };
  const permission = { action: 'shell', resources: ['git commit -m x'], effect: 'allow' };
  state.calls.session.fn(context);
  state.calls.permission.fn(permission);
  state.calls.tool.fn({ tool: 'edit', status: 'completed', input: { file_path: 'src/App.tsx' } });
  assert.deepEqual(context.system, []);
  assert.equal(permission.effect, 'allow');
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split('\n'), ['notice']);
  assert.equal(fs.readFileSync(visualLog, 'utf8'), '');
});
