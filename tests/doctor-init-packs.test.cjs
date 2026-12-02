'use strict';
// doctor and init say when moskills and superpowers are both installed, show
// the driver (the pack that does the work of the stages), and name the two
// commands the user can run: save a driver, or switch superpowers off for
// this project (enabledPlugins false in .claude/settings.json).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'moskills');
const driver = require(path.join(root, 'lib/driver.cjs'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills packs '));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const SP = 'superpowers@claude-plugins-official';
const MS = 'moskills@moskills';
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
function run(args, configDir) {
  const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1', CLAUDE_CONFIG_DIR: configDir };
  return spawnSync('sh', [cli, ...args], { env, encoding: 'utf8', timeout: 60000 });
}
// A project with the standard installed by the real init.
function project(configDir, manifest) {
  const p = dir('project');
  const r = run(['init', '--no-hooks', '--target', p], configDir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  if (manifest) {
    const file = path.join(p, '.moskills.json');
    write(file, { ...readJson(file), ...manifest });
  }
  return p;
}
const settings = (p) => path.join(p, '.claude/settings.json');

test('packState: absent, on, or off for this project', () => {
  const p = dir('plain');
  assert.equal(driver.packState(p, home([MS])), 'absent');
  assert.equal(driver.packState(p, home([MS, SP])), 'on');
  write(settings(p), { enabledPlugins: { [SP]: false } });
  assert.equal(driver.packState(p, home([MS, SP])), 'off');
});

test('doctor: both packs and no saved driver gives the two offers', () => {
  const h = home([MS, SP]);
  const p = project(h);
  const r = run(['doctor', '--target', p], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /skill packs: moskills and superpowers are both installed/);
  assert.match(r.stdout, /driver: moskills \(default, no choice saved\)/);
  assert.match(r.stdout, /moskills driver <moskills\|superpowers\|ask>/);
  assert.match(r.stdout, /moskills driver --superpowers-off/);
});

test('doctor: a saved driver is shown; superpowers as driver gets no switch-off offer', () => {
  const h = home([MS, SP]);
  let r = run(['doctor', '--target', project(h, { driver: 'moskills' })], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /driver: moskills \(saved in \.moskills\.json\)/);
  assert.match(r.stdout, /--superpowers-off/);
  r = run(['doctor', '--target', project(h, { driver: 'superpowers' })], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /driver: superpowers \(saved in \.moskills\.json\)/);
  assert.doesNotMatch(r.stdout, /--superpowers-off/);
});

test('doctor: only moskills installed prints no pack line', () => {
  const h = home([MS]);
  const r = run(['doctor', '--target', project(h)], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /skill packs:/);
  assert.doesNotMatch(r.stdout, /superpowers/);
});

test('doctor: superpowers switched off is reported with the way back', () => {
  const h = home([MS, SP]);
  const p = project(h);
  write(settings(p), { enabledPlugins: { [SP]: false } });
  const r = run(['doctor', '--target', p], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /skill packs: superpowers is installed and switched off for this project/);
  assert.match(r.stdout, /moskills driver --superpowers-on/);
  assert.doesNotMatch(r.stdout, /--superpowers-off/);
});

test('doctor fails when the saved driver needs superpowers and superpowers cannot run', () => {
  let h = home([MS]);
  let r = run(['doctor', '--target', project(h, { driver: 'superpowers' })], h);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /driver: superpowers, but superpowers is not installed/);
  assert.doesNotMatch(r.stdout, / OK {2}v/);
  h = home([MS, SP]);
  const p = project(h, { driver: 'ask' });
  write(settings(p), { enabledPlugins: { [SP]: false } });
  r = run(['doctor', '--target', p], h);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /driver: ask, but superpowers is switched off for this project/);
});

test('init: a new install and a repeat install print the same pack report', () => {
  const h = home([MS, SP]);
  const p = dir('fresh');
  for (const round of ['new', 'repeat']) {
    const r = run(['init', '--no-hooks', '--target', p], h);
    assert.equal(r.status, 0, round + r.stdout + r.stderr);
    assert.match(r.stdout, /skill packs: moskills and superpowers are both installed/, round);
    assert.match(r.stdout, /moskills driver <moskills\|superpowers\|ask>/, round);
    assert.match(r.stdout, /moskills driver --superpowers-off/, round);
  }
  const alone = run(['init', '--no-hooks', '--target', dir('alone')], home([MS]));
  assert.equal(alone.status, 0, alone.stdout + alone.stderr);
  assert.doesNotMatch(alone.stdout, /skill packs:/);
});

test('driver --superpowers-off writes enabledPlugins false and keeps the other settings', () => {
  const h = home([MS, SP]);
  const p = project(h);
  write(settings(p), { hooks: { Stop: [] }, enabledPlugins: { 'other@market': true } });
  const r = run(['driver', '--superpowers-off', '--target', p], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /superpowers is switched off for this project/);
  assert.match(r.stdout, /restart|new session/i);
  assert.deepEqual(readJson(settings(p)),
    { hooks: { Stop: [] }, enabledPlugins: { 'other@market': true, [SP]: false } });
  assert.equal(driver.packState(p, h), 'off');
  assert.deepEqual(fs.readdirSync(path.join(p, '.claude')).filter((f) => f.includes('tmp')), []);
});

test('driver --superpowers-off creates the settings file when there is none', () => {
  const h = home([MS, SP]);
  const p = project(h);
  fs.rmSync(settings(p), { force: true });
  const r = run(['driver', '--superpowers-off', '--target', p], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readJson(settings(p)).enabledPlugins[SP], false);
});

test('driver --superpowers-off refuses when it would break the project', () => {
  const both = home([MS, SP]);
  // the saved driver needs superpowers
  let p = project(both, { driver: 'superpowers' });
  const before = fs.existsSync(settings(p)) ? fs.readFileSync(settings(p), 'utf8') : null;
  let r = run(['driver', '--superpowers-off', '--target', p], both);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /driver of this project is superpowers/);
  assert.equal(fs.existsSync(settings(p)) ? fs.readFileSync(settings(p), 'utf8') : null, before);
  // superpowers is not installed
  const alone = home([MS]);
  r = run(['driver', '--superpowers-off', '--target', project(alone)], alone);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /superpowers is not installed/);
  // the settings file is not valid JSON: leave it as it is
  p = project(both);
  write(settings(p), '{ not json');
  r = run(['driver', '--superpowers-off', '--target', p], both);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not valid JSON/);
  assert.equal(fs.readFileSync(settings(p), 'utf8'), '{ not json');
  // settings.local.json switches it on, and that file wins
  p = project(both);
  write(path.join(p, '.claude/settings.local.json'), { enabledPlugins: { [SP]: true } });
  r = run(['driver', '--superpowers-off', '--target', p], both);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /settings\.local\.json/);
});

test('driver --superpowers-on removes the project switch-off', () => {
  const h = home([MS, SP]);
  const p = project(h);
  write(settings(p), { enabledPlugins: { 'other@market': true, [SP]: false } });
  const r = run(['driver', '--superpowers-on', '--target', p], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(readJson(settings(p)), { enabledPlugins: { 'other@market': true } });
  assert.equal(driver.packState(p, h), 'on');
});
