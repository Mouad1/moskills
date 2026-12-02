'use strict';
// Two inputs of run-state that failed in use:
// 1. `init --tasks "a,b"` gives the tasks the ids task-1, task-2. A later
//    `--task a` (the name) was "not found". A name that matches one task now
//    selects that task, and init prints the id of each task.
// 2. A folder in `--scope` made wrap and accept fail with EISDIR, because the
//    scope is hashed file by file. init and scope now refuse a folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const rs = path.join(root, 'lib/run-state-cli.cjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills init inputs '));
const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1' };
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function run(dir, args, expect = 0) {
  const r = spawnSync('node', [rs, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 60000 });
  if (expect !== null) assert.equal(r.status, expect, `run-state ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  return r;
}
function files(name) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'b.js'), 'module.exports = 2;\n');
  fs.writeFileSync(path.join(dir, 'src/c.js'), 'module.exports = 3;\n');
  return dir;
}
function project(name, tasks = 'part A,part B') {
  const dir = files(name);
  run(dir, ['init', '--goal', 'two parts', '--scope', 'a.js,b.js', '--tasks', tasks]);
  return dir;
}
const runJson = dir => JSON.parse(fs.readFileSync(path.join(dir, '.moskills/runs/default/run.json'), 'utf8'));
const task = (dir, id) => runJson(dir).tasks.find(t => t.id === id);

test('init prints the id of each task next to its name', () => {
  const dir = files('prints-ids');
  const r = run(dir, ['init', '--goal', 'g', '--scope', 'a.js', '--tasks', 'part A,part B']);
  assert.match(r.stdout, /task-1\s+part A/);
  assert.match(r.stdout, /task-2\s+part B/);
});

test('a task name selects the task in wrap, complete, scope and link', () => {
  const dir = project('by-name');
  let r = run(dir, ['scope', '--task', 'part B', '--files', 'b.js']);
  assert.match(r.stdout, /task-2/);
  assert.deepEqual(task(dir, 'task-2').scope, ['b.js']);
  r = run(dir, ['wrap', '--task', 'part A', '--auto-complete', '--silent', '--', 'true']);
  assert.equal(task(dir, 'task-1').status, 'finished');
  assert.ok(fs.existsSync(path.join(dir, '.moskills/runs/default/evidence/check-task-1.json')),
    'the check is named after the id, not the name');
  run(dir, ['wrap', '--task', 'PART B', '--silent', '--', 'true']);
  run(dir, ['complete', '--task', 'part B', '--checks', 'check-task-2']);
  assert.equal(task(dir, 'task-2').status, 'finished');
});

test('an id still selects its task when another task has that id as its name', () => {
  const dir = project('id-wins', 'task-2,other');
  run(dir, ['wrap', '--task', 'task-2', '--auto-complete', '--silent', '--', 'true']);
  assert.equal(task(dir, 'task-2').status, 'finished');
  assert.notEqual(task(dir, 'task-1').status, 'finished');
});

test('a name that two tasks share is refused with the ids to choose from', () => {
  const dir = project('shared-name', 'build,build');
  const r = run(dir, ['wrap', '--task', 'build', '--silent', '--', 'true'], 1);
  assert.match(r.stderr, /2 tasks are named "build"/);
  assert.match(r.stderr, /task-1/);
  assert.match(r.stderr, /task-2/);
});

test('a name that no task has is reported as not found', () => {
  const dir = project('no-such');
  const r = run(dir, ['complete', '--task', 'part Z'], 1);
  assert.match(r.stderr, /Task part Z not found/);
});

test('init refuses a folder in --scope and creates no run', () => {
  const dir = files('folder-init');
  const r = run(dir, ['init', '--goal', 'g', '--scope', 'a.js,src', '--tasks', 'build'], 1);
  assert.match(r.stderr, /src is a folder/);
  assert.match(r.stderr, /list the files/i);
  assert.doesNotMatch(r.stderr, /EISDIR/);
  assert.equal(fs.existsSync(path.join(dir, '.moskills/runs/default/run.json')), false);
});

test('scope refuses a folder in --files and leaves the task as it was', () => {
  const dir = project('folder-scope');
  const r = run(dir, ['scope', '--task', 'task-1', '--files', 'src'], 1);
  assert.match(r.stderr, /src is a folder/);
  assert.equal(task(dir, 'task-1').scope, undefined);
});

test('a run saved with a folder in its scope fails with a plain message, not EISDIR', () => {
  const dir = project('old-run', 'build');
  const file = path.join(dir, '.moskills/runs/default/run.json');
  fs.writeFileSync(file, JSON.stringify({ ...runJson(dir), scope: ['a.js', 'src'] }, null, 2));
  for (const args of [['wrap', '--task', 'task-1', '--silent', '--', 'true'], ['accept', '--by', 'tester']]) {
    const r = run(dir, args, null);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.stderr, /src is a folder/, args.join(' '));
    assert.doesNotMatch(r.stderr, /EISDIR/, args.join(' '));
  }
});

test('a file in --scope that does not exist yet is still accepted', () => {
  const dir = files('new-file');
  run(dir, ['init', '--goal', 'g', '--scope', 'a.js,later.js', '--tasks', 'build']);
  assert.deepEqual(runJson(dir).scope, ['a.js', 'later.js']);
});
