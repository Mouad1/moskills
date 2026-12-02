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
// A Claude config folder without plugins, so the developer's own install never changes a result.
const noPlugins = path.join(scratch, 'config-none');
fs.mkdirSync(noPlugins);
const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', CLAUDE_CONFIG_DIR: noPlugins };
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

test('hook mode emits valid JSON with the five lines for each event', () => {
  const dir = project('hook', { '.claude/STATE.md': filled });
  for (const event of ['UserPromptSubmit', 'SessionStart']) {
    const out = JSON.parse(context(dir, ['--event', event]));
    assert.equal(out.hookSpecificOutput.hookEventName, event);
    const lines = out.hookSpecificOutput.additionalContext.split('\n');
    assert.match(lines[0], /^moskills saved plan/);
    assert.deepEqual(lines.slice(1, 6).map(l => l.split(':')[0]),
      ['Goal', 'Finished (recorded)', 'Still not done', 'Blocker', 'Next']);
    // Session start adds the start-a-run nudge (no run in this project); prompts do not.
    assert.equal(lines.length, event === 'SessionStart' ? 7 : 6);
    assert.equal(lines[1], 'Goal: Ship the "context" hook \\ safely');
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

// ---------- lead block: moskills leads next to superpowers ----------

// A Claude config folder where superpowers is installed. `user` is the value in the user settings.
function configWithSuperpowers(name, user) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'superpowers@claude-plugins-official': [{ scope: 'user' }], 'moskills@moskills': [{ scope: 'user' }] } }, null, 2));
  if (user !== undefined) {
    fs.writeFileSync(path.join(dir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'superpowers@claude-plugins-official': user, 'moskills@moskills': true } }, null, 2));
  }
  return dir;
}
const withSp = { CLAUDE_CONFIG_DIR: configWithSuperpowers('config-sp', true) };
const standardWithDriver = { '.claude/standard/base.md': '## Stages and gates\nThe project sets it with `"driver"` in `.moskills.json`.\n' };
const start = (dir, extraEnv) => {
  const out = context(dir, ['--event', 'SessionStart'], extraEnv);
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : '';
};
const LEAD = /^moskills leads the workflow in this project\./;
const PAIRS = [
  ['moskills:preview', 'superpowers:brainstorming'],
  ['moskills:modular-build', 'superpowers:writing-plans'],
  ['moskills:tdd', 'superpowers:test-driven-development'],
  ['moskills:diagnose', 'superpowers:systematic-debugging'],
  ['moskills:gatekeeper', 'superpowers:verification-before-completion'],
];
function addRun(dir, tasks = 'one,two') {
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  const r = spawnSync('node', [path.join(root, 'lib/run-state-cli.cjs'), 'init', '--id', 'export', '--goal', 'g', '--scope', 'a.js', '--tasks', tasks],
    { cwd: dir, env: { ...env, MOSKILLS_NO_NOTES: '1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}
function prove(dir, task) {
  const r = spawnSync('node', [path.join(root, 'lib/run-state-cli.cjs'), 'wrap', '--id', 'export', '--task', task, '--auto-complete', '--silent', '--', 'node', '-e', '0'],
    { cwd: dir, env: { ...env, MOSKILLS_NO_NOTES: '1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test('lead block when superpowers is enabled: first in the session-start context, with each skill pair', () => {
  const dir = project('lead-on', { ...standardWithDriver, '.claude/STATE.md': filled });
  const text = start(dir, withSp);
  assert.match(text, LEAD);
  assert.match(text, /Stages and gates.*\.claude\/standard\/base\.md/);
  for (const [ours, theirs] of PAIRS) {
    const line = text.split('\n').find(l => l.includes(ours));
    assert.ok(line, `no line for ${ours}`);
    assert.ok(line.includes(theirs), `${ours} line does not name ${theirs}`);
  }
  assert.match(text, /moskills:checkpoint/);
  assert.match(text, /moskills:handoff/);
  assert.ok(text.indexOf('moskills leads') < text.indexOf('moskills saved plan'), 'the lead block comes before the saved plan');
  assert.match(text, /Goal: Ship the "context" hook/);
});

test('lead block: only at session start', () => {
  const dir = project('lead-prompt', { ...standardWithDriver, '.claude/STATE.md': filled });
  const prompt = JSON.parse(context(dir, ['--event', 'UserPromptSubmit'], withSp)).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(prompt, /moskills leads/);
  assert.doesNotMatch(context(dir, [], withSp), /moskills leads/);
});

test('no lead block without superpowers, with superpowers switched off, or with lead off', () => {
  const dir = project('lead-off', { ...standardWithDriver, '.claude/STATE.md': filled });
  assert.doesNotMatch(start(dir), /moskills leads/, 'superpowers is not installed');
  assert.doesNotMatch(start(dir, { CLAUDE_CONFIG_DIR: configWithSuperpowers('config-sp-off', false) }), /moskills leads/, 'user settings switch it off');
  assert.doesNotMatch(start(dir, { ...withSp, MOSKILLS_LEAD: '0' }), /moskills leads/, 'MOSKILLS_LEAD=0');
  assert.equal(context(dir, ['--event', 'SessionStart'], { ...withSp, MOSKILLS_NO_CONTEXT: '1' }), '');
  const helper = project('lead-driver', { ...standardWithDriver, '.claude/STATE.md': filled });
  fs.writeFileSync(path.join(helper, '.moskills.json'), '{\n  "standard": "moskills",\n  "driver": "superpowers"\n}\n');
  assert.doesNotMatch(start(helper, withSp), /moskills leads/, 'the driver is superpowers');
  // notes without .moskills.json: the saved plan still prints, the lead block does not
  const notes = path.join(scratch, 'notes-only');
  fs.mkdirSync(path.join(notes, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(notes, '.claude/STATE.md'), filled);
  const text = start(notes, withSp);
  assert.match(text, /moskills saved plan/);
  assert.doesNotMatch(text, /moskills leads/);
});

test('lead block: the first settings file that names superpowers decides', () => {
  const sp = 'superpowers@claude-plugins-official';
  const settings = on => JSON.stringify({ enabledPlugins: { [sp]: on } }, null, 2);
  const userOff = { CLAUDE_CONFIG_DIR: configWithSuperpowers('config-sp-user-off', false) };
  const noUserLine = { CLAUDE_CONFIG_DIR: configWithSuperpowers('config-sp-no-line') };
  const base = { ...standardWithDriver, '.claude/STATE.md': filled };
  assert.match(start(project('lead-no-line', base), noUserLine), LEAD, 'installed and named in no settings file: enabled');
  assert.doesNotMatch(start(project('lead-project-off', { ...base, '.claude/settings.json': settings(false) }), withSp), /moskills leads/);
  assert.match(start(project('lead-project-on', { ...base, '.claude/settings.json': settings(true) }), userOff), LEAD);
  assert.doesNotMatch(start(project('lead-local-off', { ...base, '.claude/settings.json': settings(true), '.claude/settings.local.json': settings(false) }), withSp), /moskills leads/);
  // a settings file that does not name the plugin has no effect
  assert.match(start(project('lead-other-plugin', { ...base, '.claude/settings.local.json': '{ "permissions": { "allow": [] } }' }), withSp), LEAD);
});

test('lead block: one next-step line for each project state', () => {
  const empty = project('lead-empty', { ...standardWithDriver, '.claude/STATE.md': seededState, 'tasks/todo.md': seededTodo });
  const emptyText = start(empty, withSp);
  assert.match(emptyText, LEAD);
  assert.match(emptyText, /^Next step: no scope is recorded\. Start with moskills:preview\.$/m);
  assert.match(emptyText, /\.claude\/STATE\.md and tasks\/todo\.md are empty/);
  assert.doesNotMatch(emptyText, /moskills saved plan/);

  const noRun = project('lead-no-run', { ...standardWithDriver, '.claude/STATE.md': filled });
  assert.match(start(noRun, withSp), /^Next step: a plan is recorded without a run\. Start the run, then build with moskills:tdd or moskills:modular-build\.$/m);

  const open = project('lead-open', { ...standardWithDriver, '.claude/STATE.md': filled });
  addRun(open);
  assert.match(start(open, withSp), /^Next step: run export, task task-1 is next\. Build it with moskills:tdd\.$/m);
  prove(open, 'task-1');
  assert.match(start(open, withSp), /^Next step: run export, task task-2 is next\. Build it with moskills:tdd\.$/m);
  prove(open, 'task-2');
  assert.match(start(open, withSp), /^Next step: all tasks of run export have proof\. Invoke moskills:gatekeeper\.$/m);
  assert.equal(start(open, withSp).split('\n').filter(l => l.startsWith('Next step: ')).length, 1);
});

test('lead block size and pairs: 1,200 characters or fewer with the longest next-step line', () => {
  const dir = project('lead-size', { ...standardWithDriver, '.claude/STATE.md': filled });
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  const long = 'x'.repeat(150);
  const r = spawnSync('node', [path.join(root, 'lib/run-state-cli.cjs'), 'init', '--id', long, '--goal', 'g', '--scope', 'a.js', '--tasks', long],
    { cwd: dir, env: { ...env, MOSKILLS_NO_NOTES: '1' }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const text = start(dir, withSp);
  const block = text.slice(0, text.indexOf('moskills saved plan'));
  assert.match(block, /^Next step: run x{40}, task task-1 is next\./m);
  assert.ok(block.length <= 1200, `lead block has ${block.length} characters`);
});

test('lead block in a project with an older standard: no source clause', () => {
  const dir = project('lead-old-standard', { '.claude/standard/base.md': '## Stages and gates\n| Stage | Helper when installed |\n', '.claude/STATE.md': filled });
  const text = start(dir, withSp);
  assert.match(text, LEAD);
  assert.doesNotMatch(text, /\.claude\/standard\/base\.md/);
});
