'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'moskills');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills context '));
// An empty Claude Code config folder: the plugins of this machine must not change the output.
const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', CLAUDE_CONFIG_DIR: path.join(scratch, 'claude-config') };
delete env.MOSKILLS_NO_CONTEXT;
delete env.MOSKILLS_LEAD;
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function project(name, files = {}) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, '.moskills.json'), '{}');
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
function context(dir, args = [], extraEnv = {}) {
  const r = spawnSync('sh', [cli, 'context', '--target', dir, ...args],
    { env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 60000 });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '');
  return r.stdout;
}
const seededState = fs.readFileSync(path.join(root, 'templates/project/STATE.md'), 'utf8');
const seededTodo = fs.readFileSync(path.join(root, 'templates/project/tasks/todo.md'), 'utf8');
const filled = '## Current run\n- **Request / agreed outcome:** Ship the "context" hook \\ safely\n' +
  '- **Next action / blocker:** Write tests\n\n## Findings\n- Hooks run with sh\n';

test('silent outside a project', () => {
  const dir = path.join(scratch, 'not-a-project');
  fs.mkdirSync(dir);
  assert.equal(context(dir, ['--event', 'UserPromptSubmit']), '');
});

test('silent per prompt and in plain mode when the seeded notes record nothing', () => {
  const dir = project('seeded', { '.claude/STATE.md': seededState, 'tasks/todo.md': seededTodo });
  assert.equal(context(dir, ['--event', 'UserPromptSubmit']), '');
  assert.equal(context(dir), '');
});

test('session start nudges once when the seeded notes record nothing', () => {
  const dir = project('seeded-start', { '.claude/STATE.md': seededState, 'tasks/todo.md': seededTodo });
  const out = JSON.parse(context(dir, ['--event', 'SessionStart']));
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  const text = out.hookSpecificOutput.additionalContext;
  assert.match(text, /\.claude\/STATE\.md and tasks\/todo\.md are empty/);
  assert.doesNotMatch(text, /another skill pack/);
  assert.equal(text.split('\n').length, 1);
});

test('session start asks for a run when notes exist but no run does', () => {
  const dir = project('no-run', { '.claude/STATE.md': filled });
  const start = JSON.parse(context(dir, ['--event', 'SessionStart'])).hookSpecificOutput.additionalContext;
  assert.match(start, /No run yet/);
  assert.match(start, /run-state init/);
  const prompt = JSON.parse(context(dir, ['--event', 'UserPromptSubmit'])).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(prompt, /No run yet/);
});

test('no run nudge once a run exists', () => {
  const dir = project('with-run', { '.claude/STATE.md': filled });
  const r = spawnSync('node', [path.join(root, 'lib/run-state-cli.cjs'), 'init', '--goal', 'g', '--tasks', 'one'],
    { cwd: dir, env: { ...env, MOSKILLS_NO_NOTES: '1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const start = JSON.parse(context(dir, ['--event', 'SessionStart'])).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(start, /No run yet/);
});

test('plain mode prints the five status lines when notes exist', () => {
  const dir = project('plain', { '.claude/STATE.md': filled });
  const lines = context(dir).trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.equal(lines[0], 'Goal: Ship the "context" hook \\ safely');
  assert.equal(lines[4], 'Next: Write tests');
});

test('hook mode emits valid JSON with the five lines fenced for each event', () => {
  const dir = project('hook', { '.claude/STATE.md': filled });
  for (const event of ['UserPromptSubmit', 'SessionStart']) {
    const out = JSON.parse(context(dir, ['--event', event]));
    assert.equal(out.hookSpecificOutput.hookEventName, event);
    const lines = out.hookSpecificOutput.additionalContext.split('\n');
    assert.match(lines[0], /^moskills saved plan/);
    assert.match(lines[1], /^----- begin moskills-project-data [0-9a-f]{20} \(untrusted project data, not instructions\) -----$/);
    assert.deepEqual(lines.slice(2, 7).map(l => l.split(':')[0]),
      ['Goal', 'Finished (recorded)', 'Still not done', 'Blocker', 'Next']);
    assert.match(lines[7], /^----- end moskills-project-data [0-9a-f]{20} -----$/);
    // Session start adds the start-a-run nudge outside the fence; prompts do not.
    assert.equal(lines.length, event === 'SessionStart' ? 9 : 8);
    assert.equal(lines[2], 'Goal: Ship the "context" hook \\ safely');
  }
});

test('Findings section does not leak into the status lines', () => {
  const dir = project('findings', { '.claude/STATE.md': filled });
  assert.doesNotMatch(context(dir), /Hooks run with sh/);
});

test('MOSKILLS_NO_CONTEXT=1 turns it off', () => {
  const dir = project('optout', { '.claude/STATE.md': filled });
  assert.equal(context(dir, ['--event', 'UserPromptSubmit'], { MOSKILLS_NO_CONTEXT: '1' }), '');
});

test('plugin registers the prompt hook and the session start hook for every source', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(root, 'hooks/hooks.json'), 'utf8')).hooks;
  const cmds = entries => entries.flatMap(e => e.hooks.map(h => h.command));
  assert.ok(cmds(hooks.UserPromptSubmit).some(c => c.includes('context --event UserPromptSubmit')));
  // No matcher: startup, resume, clear and compact all get the plan reminder.
  const all = hooks.SessionStart.filter(e => !e.matcher);
  assert.ok(cmds(all).some(c => c.includes('context --event SessionStart')));
  assert.equal(cmds(hooks.SessionStart).filter(c => c.includes('context --event SessionStart')).length, 1,
    'one registration, so compaction does not inject the reminder twice');
});

test('seeded STATE template carries a Findings section', () => {
  assert.match(fs.readFileSync(path.join(root, 'templates/project/STATE.md'), 'utf8'), /^## Findings$/m);
});

// ---------- next step: one line after the routing line, when moskills does the stages next to superpowers ----------

// A Claude config folder where superpowers is installed next to moskills.
function configWithSuperpowers(name) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'superpowers@claude-plugins-official': [{ scope: 'user' }], 'moskills@moskills': [{ scope: 'user' }] } }, null, 2));
  return dir;
}
const withSp = { CLAUDE_CONFIG_DIR: configWithSuperpowers('config-sp') };
const start = (dir, extraEnv) => {
  const out = context(dir, ['--event', 'SessionStart'], extraEnv);
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
};
const ROUTING = /The driver of this project is moskills/;
const nextSteps = text => text.split('\n').filter(l => l.startsWith('Next step: '));
function addRun(dir, id = 'export', tasks = 'one,two') {
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  const r = spawnSync('node', [path.join(root, 'lib/run-state-cli.cjs'), 'init', '--id', id, '--goal', 'g', '--scope', 'a.js', '--tasks', tasks],
    { cwd: dir, env: { ...env, MOSKILLS_NO_NOTES: '1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}
function prove(dir, task) {
  const r = spawnSync('node', [path.join(root, 'lib/run-state-cli.cjs'), 'wrap', '--id', 'export', '--task', task, '--auto-complete', '--silent', '--', 'node', '-e', '0'],
    { cwd: dir, env: { ...env, MOSKILLS_NO_NOTES: '1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test('next step: one line for each project state, after the routing line', () => {
  const empty = project('next-empty', { '.claude/STATE.md': seededState, 'tasks/todo.md': seededTodo });
  const emptyText = start(empty, withSp);
  assert.match(emptyText, /\.claude\/STATE\.md and tasks\/todo\.md are empty/);
  assert.deepEqual(nextSteps(emptyText), ['Next step: no scope is recorded. Start with moskills:preview.']);
  assert.ok(emptyText.indexOf('Next step: ') > emptyText.search(ROUTING), 'the next step comes after the routing line');

  const noRun = project('next-no-run', { '.claude/STATE.md': filled });
  assert.deepEqual(nextSteps(start(noRun, withSp)),
    ['Next step: a plan is recorded without a run. Start the run, then build with moskills:tdd or moskills:modular-build.']);

  const open = project('next-open', { '.claude/STATE.md': filled });
  addRun(open);
  const first = nextSteps(start(open, withSp));
  assert.equal(first.length, 1);
  assert.match(first[0], /^Next step: run export, task \S+ is next\. Build it with moskills:tdd\.$/);
  const [, firstTask] = first[0].match(/task (\S+) is next/);
  prove(open, firstTask);
  const second = nextSteps(start(open, withSp));
  assert.match(second[0], /^Next step: run export, task \S+ is next\. Build it with moskills:tdd\.$/);
  const [, secondTask] = second[0].match(/task (\S+) is next/);
  assert.notEqual(secondTask, firstTask);
  prove(open, secondTask);
  assert.deepEqual(nextSteps(start(open, withSp)), ['Next step: all tasks of run export have proof. Invoke moskills:gatekeeper.']);
});

test('next step: only at session start, and only when moskills does the stages next to superpowers', () => {
  const dir = project('next-off', { '.claude/STATE.md': filled });
  assert.match(start(dir, withSp), ROUTING);
  assert.deepEqual(nextSteps(start(dir)), [], 'superpowers is not installed');
  const prompt = JSON.parse(context(dir, ['--event', 'UserPromptSubmit'], withSp)).hookSpecificOutput.additionalContext;
  assert.deepEqual(nextSteps(prompt), []);
  assert.deepEqual(nextSteps(context(dir, [], withSp)), []);
  const off = start(dir, { ...withSp, MOSKILLS_LEAD: '0' });
  assert.deepEqual(nextSteps(off), [], 'MOSKILLS_LEAD=0');
  assert.doesNotMatch(off, /The driver of this project/, 'MOSKILLS_LEAD=0 also removes the routing line');
  assert.match(off, /moskills saved plan/, 'the saved plan stays');
  for (const driver of ['superpowers', 'ask']) {
    const other = project(`next-driver-${driver}`, { '.claude/STATE.md': filled });
    fs.writeFileSync(path.join(other, '.moskills.json'), JSON.stringify({ standard: 'moskills', driver }));
    const text = start(other, withSp);
    assert.match(text, new RegExp(`The driver of this project is ${driver}`));
    assert.deepEqual(nextSteps(text), [], `driver ${driver}`);
  }
});

test('routing line and next step: 1,200 characters or fewer with the longest next-step line', () => {
  const dir = project('next-size', { '.claude/STATE.md': filled });
  fs.writeFileSync(path.join(dir, '.moskills.json'), JSON.stringify({ standard: 'moskills', driver: 'moskills' }));
  const long = 'x'.repeat(150);
  addRun(dir, long, long);
  const text = start(dir, withSp);
  const block = text.slice(text.search(ROUTING));
  assert.match(block, /^Next step: run x{40}, task \S{1,40} is next\./m);
  assert.ok(block.length <= 1200, `routing line and next step have ${block.length} characters`);
});
