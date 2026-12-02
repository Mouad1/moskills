'use strict';
// Plain routing lines: which skill pack does each stage of work.
// 1. At session start, when superpowers is installed next to moskills.
// 2. In the managed block of the project CLAUDE.md (init and sync write it).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'moskills');
const driver = require(path.join(root, 'lib/driver.cjs'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills routing text '));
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
function run(args, configDir) {
  const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1', MOSKILLS_CLAUDE: '/nonexistent/claude' };
  delete env.MOSKILLS_NO_CONTEXT;
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  return spawnSync('sh', [cli, ...args], { env, encoding: 'utf8', timeout: 60000 });
}
function sessionStart(p, h, event = 'SessionStart') {
  const r = run(['context', '--target', p, '--event', event], h);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}

test('driver moskills: the line names the moskills skill of each stage', () => {
  const line = driver.routing(project({ driver: 'moskills' }), home([MS, SP]));
  assert.match(line, /The driver of this project is moskills/);
  for (const skill of ['moskills:preview', 'moskills:modular-build', 'moskills:tdd', 'moskills:diagnose',
    'moskills:gatekeeper', 'moskills:handoff', 'moskills:learn']) {
    assert.ok(line.includes(skill), `missing ${skill}`);
  }
  assert.match(line, /Do not invoke a superpowers skill for these stages, unless the user names that skill/);
  assert.match(line, /takes precedence over the using-superpowers text/);
});

test('no saved driver: the same line as moskills, because moskills is the default', () => {
  const h = home([MS, SP]);
  assert.equal(driver.routing(project(), h), driver.routing(project({ driver: 'moskills' }), h));
});

test('driver superpowers: superpowers does the stage work and the moskills gates stay', () => {
  const line = driver.routing(project({ driver: 'superpowers' }), home([MS, SP]));
  assert.match(line, /The driver of this project is superpowers/);
  assert.match(line, /gate/);
  assert.match(line, /Stages and gates/);
  assert.doesNotMatch(line, /Do not invoke a superpowers skill/);
});

test('driver ask: the agent asks at the start of each stage', () => {
  const line = driver.routing(project({ driver: 'ask' }), home([MS, SP]));
  assert.match(line, /The driver of this project is ask/);
  assert.match(line, /ask the user which pack does that stage/);
});

test('no line when superpowers is absent or switched off', () => {
  assert.equal(driver.routing(project({ driver: 'moskills' }), home([MS])), '');
  const p = project();
  write(path.join(p, '.claude/settings.json'), { enabledPlugins: { [SP]: false } });
  assert.equal(driver.routing(p, home([MS, SP])), '');
});

test('session start carries the routing line; each prompt does not', () => {
  const h = home([MS, SP]);
  const p = project({ driver: 'moskills' });
  assert.match(sessionStart(p, h), /The driver of this project is moskills/);
  assert.equal(sessionStart(p, h, 'UserPromptSubmit'), '');
  assert.doesNotMatch(sessionStart(p, home([MS])), /The driver of this project/);
});

test('session start with no saved driver: the question, then the routing line', () => {
  const text = sessionStart(project(), home([MS, SP]));
  assert.ok(text.indexOf('Ask the user once') !== -1);
  assert.ok(text.indexOf('The driver of this project is moskills') > text.indexOf('Ask the user once'));
});

test('a folder without the standard gets nothing', () => {
  const plain = dir('plain');
  assert.equal(sessionStart(plain, home([MS, SP])), '');
  assert.equal(driver.routing(plain, home([MS, SP])), '');
});

test('init writes the routing line inside the managed block of CLAUDE.md', () => {
  const p = dir('fresh');
  const r = run(['init', '--target', p, '--no-hooks'], home([MS]));
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(path.join(p, 'CLAUDE.md'), 'utf8');
  const block = text.slice(text.indexOf('moskills:begin'), text.indexOf('moskills:end'));
  assert.match(block, /Skill routing:/);
  assert.match(block, /`"driver"` in `\.moskills\.json`/);
  assert.match(block, /also when another skill pack says to use its own skills first/);
  assert.match(block, /@\.claude\/standard\/base\.md/);
});

test('sync adds the routing line to a project installed before it existed, once', () => {
  const p = dir('older');
  const h = home([MS]);
  assert.equal(run(['init', '--target', p, '--no-hooks'], h).status, 0);
  const file = path.join(p, 'CLAUDE.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((l) => !l.startsWith('Skill routing:')).join('\n'));
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Skill routing:/);
  assert.equal(run(['sync', '--target', p], h).status, 0);
  assert.equal(run(['sync', '--target', p], h).status, 0);
  assert.equal(fs.readFileSync(file, 'utf8').match(/Skill routing:/g).length, 1);
});
