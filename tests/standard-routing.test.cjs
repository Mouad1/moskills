'use strict';
// The standard keeps control of the flow when other skill packs are installed:
// a stage table names the gate at each stage boundary, helper skills hand back
// to it, and `moskills init` ships that text into projects.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const base = fs.readFileSync(path.join(root, 'templates/managed/base.md'), 'utf8');
const protocol = fs.readFileSync(path.join(root, 'templates/managed/session-protocol.md'), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills routing '));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function section(text, heading) {
  const start = text.indexOf(`## ${heading}\n`);
  assert.notEqual(start, -1, `missing section: ${heading}`);
  const next = text.indexOf('\n## ', start + 1);
  return text.slice(start, next === -1 ? undefined : next);
}

test('base.md has a stage table with a gate at every stage boundary', () => {
  const stages = section(base, 'Stages and gates');
  for (const stage of ['Idea to spec', 'Spec to plan', 'Build a task', 'UI change', 'Module or feature done', 'Pause']) {
    assert.match(stages, new RegExp(`\\| ${stage} \\|`), `missing stage row: ${stage}`);
  }
  assert.match(stages, /superpowers:brainstorming/);
  assert.match(stages, /\/preview/);
  assert.match(stages, /run-state init/);
  assert.match(stages, /run-state wrap/);
  assert.match(stages, /run-state accept/);
  assert.match(stages, /```mermaid/, 'documentation rule: the section needs a diagram');
});

test('helper skills hand control back to the stage table', () => {
  const stages = section(base, 'Stages and gates');
  assert.match(stages, /return to this table before invoking anything else/i);
  assert.match(stages, /never replaces? `\.claude\/STATE\.md`/);
  assert.match(stages, /Agreed scope/);
});

test('the moskills skill does each stage by default; a helper only when the driver setting says so', () => {
  const stages = section(base, 'Stages and gates');
  // the moskills skill comes first in the table, the helper last
  assert.match(stages, /\| Stage \| moskills skill \| Gate before the next stage \| Helper, only when the driver is `superpowers` \|/);
  assert.match(stages, /`"driver"` in `\.moskills\.json`/);
  assert.match(stages, /`moskills` \(the default\)/);
  assert.match(stages, /Do not invoke a skill of another pack for a stage/);
  assert.match(stages, /unless the user names that skill/);
  assert.doesNotMatch(stages, /Helper when installed/);
  assert.doesNotMatch(stages, /helper or \/preview/);
});

test('no moskills text hands a stage to another skill pack', () => {
  const preview = fs.readFileSync(path.join(root, 'templates/claude/skills/preview/SKILL.md'), 'utf8');
  const description = preview.match(/^description: (.*)$/m)[1];
  assert.doesNotMatch(description, /let it finish/i);
  assert.doesNotMatch(description, /another brainstorming skill/i);
  const cli = fs.readFileSync(path.join(root, 'moskills'), 'utf8');
  assert.doesNotMatch(cli, /even when another skill pack drives/);
  // the reminder itself is still there
  assert.match(cli, /record the agreed scope and plan there and checkpoint at each milestone/);
});

test('session protocol runs long commands in the background and commits on proof', () => {
  const during = section(protocol, 'During work');
  assert.match(during, /background/i);
  assert.match(during, /propose a commit as soon as/i);
});

test('init ships the stage table into the project standard', () => {
  const dir = path.join(scratch, 'project');
  fs.mkdirSync(dir);
  const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_CLAUDE: '/nonexistent/claude' };
  const r = spawnSync('sh', [path.join(root, 'moskills'), 'init', '--target', dir],
    { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  const shipped = fs.readFileSync(path.join(dir, '.claude/standard/base.md'), 'utf8');
  assert.match(shipped, /## Stages and gates\n/);
});

test('the stage rule also names the superpowers skills for a bug and for a done check', () => {
  const stages = section(base, 'Stages and gates');
  assert.match(stages, /`\/diagnose`, not `superpowers:systematic-debugging`/);
  assert.match(stages, /`\/gatekeeper`, not `superpowers:verification-before-completion` or `superpowers:finishing-a-development-branch`/);
});

test('sync keeps the driver that the project set in .moskills.json', () => {
  const dir = path.join(scratch, 'driver');
  fs.mkdirSync(dir);
  const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_CLAUDE: '/nonexistent/claude' };
  const cli = args => spawnSync('sh', [path.join(root, 'moskills'), ...args, '--target', dir], { env, encoding: 'utf8', timeout: 60000 });
  assert.equal(cli(['init']).status, 0);
  const file = path.join(dir, '.moskills.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).driver, undefined, 'no driver line by default');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...manifest, driver: 'superpowers' }, null, 2) + '\n');
  const r = cli(['sync']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).driver, 'superpowers');
  // a value that is not a driver is not kept
  fs.writeFileSync(file, JSON.stringify({ ...manifest, driver: 'other' }, null, 2) + '\n');
  assert.equal(cli(['sync']).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).driver, undefined);
});
