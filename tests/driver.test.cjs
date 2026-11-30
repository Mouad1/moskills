'use strict';
// The driver setting: a project saves which skill pack does the work of the
// stages ("driver" in .moskills.json: moskills, superpowers or ask). When
// moskills and superpowers are both installed and nothing is saved, the
// session start tells the agent to ask the user once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'moskills');
const driver = require(path.join(root, 'lib/driver.cjs'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills driver '));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

let n = 0;
function dir(name) {
  const d = path.join(scratch, `${++n}-${name}`);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
// A Claude Code config folder with the named plugins installed for the user.
function home(plugins) {
  const d = dir('home');
  const list = {};
  for (const p of plugins) list[p] = [{ scope: 'user', version: '1.0.0' }];
  write(path.join(d, 'plugins/installed_plugins.json'), { version: 2, plugins: list });
  return d;
}
function project(manifest = {}) {
  const d = dir('project');
  write(path.join(d, '.moskills.json'), { standard: 'moskills', version: '0.0.0', ...manifest });
  return d;
}
const SP = 'superpowers@claude-plugins-official';
const MS = 'moskills@moskills';
function run(args, configDir, extraEnv = {}) {
  const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1', ...extraEnv };
  delete env.MOSKILLS_NO_CONTEXT;
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  return spawnSync('sh', [cli, ...args], { env, encoding: 'utf8', timeout: 60000 });
}

test('read gives the saved driver, and null when none or not valid', () => {
  assert.equal(driver.read(project()), null);
  assert.equal(driver.read(project({ driver: 'superpowers' })), 'superpowers');
  assert.equal(driver.read(project({ driver: 'ask' })), 'ask');
  assert.equal(driver.read(project({ driver: 'other-pack' })), null);
  assert.equal(driver.read(dir('no-manifest')), null);
});

test('set writes the driver and keeps every other field', () => {
  const p = project({ profile: 'web', agents: true });
  driver.set(p, 'superpowers');
  assert.deepEqual(readJson(path.join(p, '.moskills.json')),
    { standard: 'moskills', version: '0.0.0', profile: 'web', agents: true, driver: 'superpowers' });
  driver.set(p, 'moskills');
  assert.equal(driver.read(p), 'moskills');
  assert.deepEqual(fs.readdirSync(p), ['.moskills.json'], 'no temporary file is left behind');
});

test('set refuses an unknown value and a folder without the standard', () => {
  const p = project();
  assert.throws(() => driver.set(p, 'both'), /moskills, superpowers or ask/);
  assert.equal(driver.read(p), null);
  assert.throws(() => driver.set(dir('plain'), 'moskills'), /moskills init/);
});

test('otherPack is true only when superpowers is installed and not switched off', () => {
  const p = project();
  assert.equal(driver.otherPack(p, home([MS])), false);
  assert.equal(driver.otherPack(p, home([MS, SP])), true);
  // switched off for this project
  write(path.join(p, '.claude/settings.json'), { enabledPlugins: { [SP]: false } });
  assert.equal(driver.otherPack(p, home([MS, SP])), false);
  // switched off for the user, on again for this project
  const h = home([MS, SP]);
  write(path.join(h, 'settings.json'), { enabledPlugins: { [SP]: false } });
  const q = project();
  assert.equal(driver.otherPack(q, h), false);
  write(path.join(q, '.claude/settings.local.json'), { enabledPlugins: { [SP]: true } });
  assert.equal(driver.otherPack(q, h), true);
});

test('question: one instruction when both packs are present and no driver is saved', () => {
  const both = home([MS, SP]);
  const q = driver.question(project(), both, 'moskills');
  assert.match(q, /moskills and superpowers/);
  assert.match(q, /Ask the user once/);
  assert.match(q, /moskills driver <moskills\|superpowers\|ask>/);
  assert.match(q, /Until the user answers, the driver is moskills/);
  assert.equal(driver.question(project({ driver: 'moskills' }), both, 'moskills'), '');
  assert.equal(driver.question(project({ driver: 'ask' }), both, 'moskills'), '');
  assert.equal(driver.question(project(), home([MS]), 'moskills'), '');
});

test('moskills driver prints the driver, and saves a new one', () => {
  const p = project();
  const h = home([MS, SP]);
  let r = run(['driver', '--target', p], h);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /driver: moskills \(default, no choice saved\)/);
  assert.match(r.stdout, /superpowers is also installed/);
  r = run(['driver', 'superpowers', '--target', p], h);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /driver: superpowers \(saved in \.moskills\.json\)/);
  assert.equal(readJson(path.join(p, '.moskills.json')).driver, 'superpowers');
  r = run(['driver', '--target', p], h);
  assert.match(r.stdout, /driver: superpowers\n/);
});

test('moskills driver fails with a clear line on a wrong value or folder', () => {
  let r = run(['driver', 'both', '--target', project()], home([MS]));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /moskills, superpowers or ask/);
  r = run(['driver', 'moskills', '--target', dir('plain')], home([MS]));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /moskills init/);
});

test('sync keeps the saved driver', () => {
  const p = dir('synced');
  const h = home([MS]);
  let r = run(['init', '--target', p, '--no-hooks'], h, { MOSKILLS_CLAUDE: '/nonexistent/claude' });
  assert.equal(r.status, 0, r.stderr);
  driver.set(p, 'ask');
  r = run(['sync', '--target', p], h, { MOSKILLS_CLAUDE: '/nonexistent/claude' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readJson(path.join(p, '.moskills.json')).driver, 'ask');
});

function sessionStart(p, h) {
  const r = run(['context', '--target', p, '--event', 'SessionStart'], h);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}

test('session start carries the question until a driver is saved', () => {
  const p = project();
  const h = home([MS, SP]);
  assert.match(sessionStart(p, h), /Ask the user once/);
  driver.set(p, 'moskills');
  assert.doesNotMatch(sessionStart(p, h), /Ask the user once/);
});

test('session start has no question when superpowers is absent, and none on each prompt', () => {
  const p = project();
  assert.doesNotMatch(sessionStart(p, home([MS])), /Ask the user once/);
  const r = run(['context', '--target', p, '--event', 'UserPromptSubmit'], home([MS, SP]));
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /Ask the user once/);
});

test('session start keeps the saved-plan lines next to the question', () => {
  const p = project();
  write(path.join(p, '.claude/STATE.md'),
    '## Current run\n- **Request / agreed outcome:** Ship the export\n- **Next action / blocker:** Write tests\n');
  const text = sessionStart(p, home([MS, SP]));
  assert.match(text, /Ask the user once/);
  assert.match(text, /Ship the export/);
});
