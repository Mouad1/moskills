'use strict';
// The harness that replays trigger cases next to another plugin (evals/env-triggers.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const harness = path.join(__dirname, '..', 'evals', 'env-triggers.cjs');
const h = require(harness);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'env-triggers-test-'));
const aCase = (over = {}) => ({ name: 'c', tags: [], prompt: 'p', match: '"skill"\\s*:\\s*"(?:[\\w-]+:)?preview"', min: 1, max: Infinity, ...over });

test('loading the harness as a module runs nothing', () => {
  assert.equal(typeof h.grade, 'function');
  assert.equal(typeof h.args, 'function');
});

test('grade: a moskills skill that matches passes; another pack alone does not', () => {
  assert.equal(h.grade(aCase(), ['moskills:preview']), true);
  assert.equal(h.grade(aCase(), ['superpowers:brainstorming']), false);
});

test('grade with a forbidden pack: any skill of that pack fails the run, even when the moskills skill also ran', () => {
  const forbid = ['superpowers'];
  assert.equal(h.grade(aCase(), ['moskills:preview', 'superpowers:brainstorming'], forbid), false);
  assert.equal(h.grade(aCase(), ['moskills:preview'], forbid), true);
  // a "stay quiet" case (max 0) fails when the forbidden pack runs
  assert.equal(h.grade(aCase({ match: undefined, min: 0, max: 0 }), ['superpowers:brainstorming'], forbid), false);
  assert.equal(h.grade(aCase({ match: undefined, min: 0, max: 0 }), [], forbid), true);
  // without the option, the old behaviour holds
  assert.equal(h.grade(aCase({ match: undefined, min: 0, max: 0 }), ['superpowers:brainstorming']), true);
  // a pack name is matched whole: "superpowers-lite:x" is not "superpowers"
  assert.equal(h.grade(aCase(), ['moskills:preview', 'superpowers-lite:x'], forbid), true);
});

test('args: the new options are read', () => {
  const o = h.args(['--home', '/h', '--fail-on-pack', 'superpowers', '--project-settings', 's.json', '--claude-md', 'c.md', '--list']);
  assert.deepEqual(o.forbid, ['superpowers']);
  assert.equal(o.projectSettings, 's.json');
  assert.equal(o.claudeMd, 'c.md');
  assert.equal(o.list, true);
});

test('prepareCwd: copies the project settings into .claude/settings.local.json of the run folder', () => {
  const dir = tmp(), src = path.join(tmp(), 'off.json');
  fs.writeFileSync(src, '{"enabledPlugins":{"superpowers@claude-plugins-official":false}}');
  h.prepareCwd(dir, src);
  assert.equal(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'), fs.readFileSync(src, 'utf8'));
  const bare = tmp();
  h.prepareCwd(bare, undefined);
  assert.equal(fs.existsSync(path.join(bare, '.claude')), false);
});

test('prepareHome: writes the CLAUDE.md with a marker, and removes only a file it wrote', () => {
  const home = tmp(), src = path.join(tmp(), 'c.md');
  fs.writeFileSync(src, '# rules\nuse the skills\n');
  h.prepareHome(home, src);
  const file = path.join(home, '.claude', 'CLAUDE.md');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(h.CLAUDE_MD_MARKER));
  assert.ok(text.includes('use the skills'));
  h.prepareHome(home, undefined);
  assert.equal(fs.existsSync(file), false);
  // a CLAUDE.md that the harness did not write is left alone
  fs.writeFileSync(file, 'mine\n');
  h.prepareHome(home, undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine\n');
});

test('--list prints the cases, the run count and a cost estimate, and runs nothing', () => {
  const cases = tmp();
  for (const [n, tags] of [['a-one', 'routing'], ['b-two', 'routing'], ['c-other', 'core']]) {
    fs.mkdirSync(path.join(cases, n));
    fs.writeFileSync(path.join(cases, n, 'case.yaml'), `name: ${n}\ntags: [${tags}]\nexecution:\n  prompt: "hello"\ngraders:\n  - name: g\n    input_match: 'x'\n`);
  }
  // PATH without `claude`: a real run would fail, a listing must not need it
  const res = spawnSync(process.execPath, [harness, '--home', tmp(), '--cases-dir', cases, '--tag', 'routing', '--runs', '3', '--list'],
    { encoding: 'utf8', env: { ...process.env, PATH: path.dirname(process.execPath) } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /a-one/);
  assert.match(res.stdout, /b-two/);
  assert.doesNotMatch(res.stdout, /c-other/);
  assert.match(res.stdout, /2 cases × 3 runs = 6 runs/);
  assert.match(res.stdout, /about \$0\.60/);
});

test('args: --standard is read, and is off by default', () => {
  assert.equal(h.args(['--home', '/h', '--standard']).standard, true);
  assert.equal(h.args(['--home', '/h']).standard, false);
});

test('prepareCwd with the standard: the run folder is a moskills project with the routing line and no saved driver', () => {
  const dir = tmp(), home = tmp();
  h.prepareCwd(dir, undefined, { standard: true, home });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.moskills.json'), 'utf8'));
  assert.equal(manifest.standard, 'moskills');
  assert.equal(manifest.driver, undefined, 'the default driver is measured, so none is saved');
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /Skill routing:/);
  assert.ok(fs.existsSync(path.join(dir, '.claude', 'STATE.md')));
  // the project settings still land next to the standard
  const both = tmp(), src = path.join(tmp(), 'off.json');
  fs.writeFileSync(src, '{"enabledPlugins":{}}');
  h.prepareCwd(both, src, { standard: true, home });
  assert.ok(fs.existsSync(path.join(both, '.moskills.json')));
  assert.equal(fs.readFileSync(path.join(both, '.claude', 'settings.local.json'), 'utf8'), '{"enabledPlugins":{}}');
});

test('prepareCwd without the standard leaves the run folder empty', () => {
  const dir = tmp();
  h.prepareCwd(dir, undefined, { standard: false, home: tmp() });
  assert.deepEqual(fs.readdirSync(dir), []);
});
