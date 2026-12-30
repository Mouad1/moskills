'use strict';
// moskills roadmap: the step table is checked against the rules, and drawn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseRoadmap, checkRoadmap, renderSvg, SKELETON, BEGIN, END } = require('../lib/roadmap.cjs');

const cli = path.resolve(__dirname, '../bin/moskills.cjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-roadmap-'));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const HEAD = '| # | Step | State | When | Next | Needs | Rules |\n| --- | --- | --- | --- | --- | --- | --- |\n';
const RULES = `| ID | Rule | Expected | Proof | State | Source |
| --- | --- | --- | --- | --- | --- |
| APP-1 | A | x | \`tests/a.js\` | accepted | s |
| APP-2 | B | x | none yet | accepted | s |
| APP-3 | C | x | \`tests/c.js\` | accepted | s |
`;
let n = 0;
function project(rows, rules) {
  const dir = path.join(scratch, `p${++n}`);
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  if (rows != null) fs.writeFileSync(path.join(dir, 'docs/roadmap.md'), `# Plan\n\n${HEAD}${rows}\n`);
  if (rules) fs.writeFileSync(path.join(dir, 'docs/rules.md'), rules);
  return dir;
}
const call = (dir, ...args) => spawnSync(process.execPath, [cli, 'roadmap', ...args, '--target', dir], { encoding: 'utf8' });
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const errorsOf = (rows, rules) => {
  const dir = project(rows, rules);
  call(dir, 'draw');
  return JSON.parse(call(dir, 'check', '--json').stdout);
};

test('init, draw and check work together, and init never overwrites', () => {
  const dir = project(null);
  assert.equal(call(dir, 'init').status, 0);
  assert.equal(read(dir, 'docs/roadmap.md'), SKELETON);
  assert.equal(call(dir, 'check').status, 1, 'not drawn yet');
  assert.equal(call(dir, 'draw').status, 0);
  const check = call(dir, 'check');
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /0 of 2 steps done/);
  const before = read(dir, 'docs/roadmap.md');
  assert.equal(call(dir, 'init').status, 1);
  assert.equal(read(dir, 'docs/roadmap.md'), before);
});

test('a step is not done while a rule has no check', () => {
  assert.deepEqual(errorsOf('| 1 | One | done | | | | APP-1..APP-3 |', RULES).errors,
    ['step 1 is done, but APP-2 has no check in its Proof column']);
  assert.deepEqual(errorsOf('| 1 | One | partly | | go on | | APP-1..APP-3 |', RULES).errors, []);
});

test('a step is not done while its saved proof is failing', () => {
  const steps = parseRoadmap(`${HEAD}| 1 | One | done | | | | APP-1 |`);
  const rules = [{ id: 'APP-1', proof: '`t`', state: 'accepted' }];
  assert.deepEqual(checkRoadmap(steps, { rules, status: { 'APP-1': 'proven' } }).errors, []);
  assert.match(checkRoadmap(steps, { rules, status: { 'APP-1': 'failing' } }).errors.join(), /proof of APP-1 is failing/);
  assert.match(checkRoadmap(steps, { rules, status: { 'APP-1': 'stale' } }).errors.join(), /proof of APP-1 is stale/);
});

test('the order of the steps is checked', () => {
  const r = errorsOf('| 1 | One | partly | | x | | |\n| 2 | Two | done | | | 1 | |\n| 3 | Three | todo | | | 9 | |');
  assert.deepEqual(r.errors, ['step 2 is done, but it needs step 1, which is partly', 'step 3 needs step 9, which is not in the table']);
  assert.match(errorsOf('| 1 | One | todo | | | 2 | |\n| 2 | Two | todo | | | 1 | |').errors.join(), /need each other: 1 -> 2 -> 1/);
  assert.match(errorsOf('| 1 | One | todo | | | | |\n| 2 | Two | building | | x | 1 | |').errors.join(), /step 2 is building/);
});

test('wrong states, numbers and rules are errors', () => {
  const r = errorsOf('| 1 | One | finished | | | | APP-9 |\n| 1 | Two | waiting | | | | APP-1, later |\n| 3 | Three | todo | | | | APP-1 |', RULES);
  const all = r.errors.join('\n');
  for (const want of [/unknown state "finished"/, /step 1 is in the table twice/, /waiting, but Next does not say/,
    /names APP-9, which is not in/, /"later" is not a rule ID/, /APP-1 is in step 1 and in step 3/]) assert.match(all, want);
  assert.match(r.warnings.join(), /2 accepted rules in no step: APP-2, APP-3/);
});

test('check finds an old picture; draw keeps the text of the user', () => {
  const dir = project('| 1 | One | todo | | | | |');
  const file = path.join(dir, 'docs/roadmap.md');
  fs.appendFileSync(file, '\nMy own note.\n');
  call(dir, 'draw');
  assert.equal(call(dir, 'check').status, 0);
  fs.writeFileSync(file, read(dir, 'docs/roadmap.md').replace('| todo |', '| done |'));
  assert.match(call(dir, 'check').stdout, /picture is old/);
  call(dir, 'draw');
  call(dir, 'draw');
  const text = read(dir, 'docs/roadmap.md');
  assert.equal(call(dir, 'check').status, 0);
  assert.match(text, /My own note\./);
  assert.equal(text.split(BEGIN).length, 2, 'one block after two draws');
});

test('Windows line ends stay, and check still agrees', () => {
  const dir = project('| 1 | One | todo | | | | |');
  const file = path.join(dir, 'docs/roadmap.md');
  fs.writeFileSync(file, read(dir, 'docs/roadmap.md').replace(/\n/g, '\r\n'));
  call(dir, 'draw');
  assert.doesNotMatch(read(dir, 'docs/roadmap.md'), /[^\r]\n/);
  assert.equal(call(dir, 'check').status, 0);
});

test('draw refuses a damaged block and a picture that is not its own', () => {
  const half = project(`| 1 | One | todo | | | | |\n\n${END}\ntext\n${BEGIN}\nlast words`);
  const before = read(half, 'docs/roadmap.md');
  assert.match(call(half, 'draw').stderr, /block is damaged/);
  assert.equal(read(half, 'docs/roadmap.md'), before);
  const other = project('| 1 | One | todo | | | | |');
  fs.writeFileSync(path.join(other, 'docs/roadmap.svg'), '<svg>mine</svg>');
  assert.equal(call(other, 'draw').status, 1);
  assert.equal(read(other, 'docs/roadmap.svg'), '<svg>mine</svg>');
});

test('the picture escapes text and shows each state in words', () => {
  const steps = parseRoadmap(`${HEAD}| 1 | <script>alert(1)</script> & "x" a \\| b | done | | | | |\n| 2 | Two | waiting | | an answer | | |`);
  assert.equal(steps[0].step, '<script>alert(1)</script> & "x" a | b');
  const svg = renderSvg(steps, null);
  assert.doesNotMatch(svg, /<script/);
  assert.match(svg, /&lt;script&gt;/);
  assert.match(svg, /fill="#b2f2bb"[\s\S]*>done</);
  assert.match(svg, /fill="#f1f3f5"[\s\S]*>waiting</);
});

test('a roadmap in prose is left alone, and unknown options fail', () => {
  const dir = project(null);
  fs.writeFileSync(path.join(dir, 'docs/roadmap.md'), '# Roadmap\n\n| Week | Goal |\n| --- | --- |\n| 1 | x |\n');
  const before = read(dir, 'docs/roadmap.md');
  assert.match(call(dir, 'draw').stderr, /no table with a Step and a State column/);
  assert.equal(read(dir, 'docs/roadmap.md'), before);
  assert.match(call(dir, 'check', '--jsn').stderr, /unknown option --jsn/);
  assert.match(spawnSync(process.execPath, [cli, 'roadmap', 'help'], { encoding: 'utf8' }).stdout, /moskills roadmap:/);
});
