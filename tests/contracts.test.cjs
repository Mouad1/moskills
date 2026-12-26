'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'bin/moskills.cjs');
const run = (args, input = '') => spawnSync(process.execPath, [cli, 'contract', ...args], { input, encoding: 'utf8' });
const finding = [
  'Finding: invoice.js:31', 'Trigger: Total a plain array', 'Failure: lines becomes undefined',
  'Impact: Invoice creation fails', 'Regression test: Check total([5]) returns 5',
].join('\n');
const review = 'Verdict: findings\nScope: Invoice patch\nLimitations: No CI\n' + finding;
const clear = 'Verdict: clear\nScope: Rename\nEvidence: Both references use cents\nLimitations: No runtime test';
const validate = report => run(['check', 'diff-review', '--json'], report);

test('CLI validates each documented contract and rejects any missing label', () => {
  const result = run(['list', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const names = JSON.parse(result.stdout);
  assert.deepEqual(names, ['align-intent', 'checkpoint', 'diagnose', 'diff-review', 'gatekeeper', 'handoff', 'learn', 'shared-language', 'system-map', 'writing-skills']);
  const { check } = require('../lib/contracts.cjs');
  const docs = fs.readFileSync(path.join(root, 'docs/command-reference.md'), 'utf8').replace(/\r\n/g, '\n');
  function template(source, name) {
    if (name === 'learn') return source.split('## Entry Format')[1].split('```markdown')[1].split('```')[0].trim();
    if (name === 'writing-skills') source = source.split('## Output\n')[1];
    return source.split('```text')[1].split('```')[0].trim();
  }
  for (const name of names) {
    const schema = JSON.parse(run(['show', name, '--json']).stdout);
    assert.equal(schema.version, 1);
    const skill = fs.readFileSync(path.join(root, 'templates/claude/skills', name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const labels = template(skill, name).split('\n').filter(line => !line.startsWith('#'))
      .map(line => line.replace(/^- /, '').split(':')[0]);
    assert.deepEqual(labels, [...schema.required, ...(schema.perFinding || [])], name);
    if (name === 'diff-review') {
      assert.equal(check(name, template(docs.split('## Skill output contracts')[1])).ok, true);
      assert.match(skill, /once: true[\s\S]+contracts\.cjs" stop diff-review/);
      continue;
    }
    const documented = template(docs.split('## /' + name + '\n')[1], name);
    assert.equal(documented, template(skill, name), name);
    const rows = schema.required.map(key => key + ': ' + (schema.choices?.[key]?.[0] || (key === 'Seen' ? '1' : 'observed result')));
    assert.equal(check(name, rows.join('\r\n')).ok, true);
    for (const row of rows) assert.equal(check(name, rows.filter(x => x !== row).join('\n')).ok, false);
  }
});

test('each finding needs its own location, trigger, failure, impact and regression test', () => {
  const two = review + '\n' + finding.replace('invoice.js:31', 'total.js:8');
  assert.equal(validate(two).status, 0);
  assert.equal(JSON.parse(validate(two).stdout).findings, 2);
  for (const bad of [review.replace('invoice.js:31', 'invoice.js'), review.replace(':31', ':0'),
    two.replace('Impact: Invoice creation fails', ''), review.replace('findings', 'clear'),
    review.replace(finding, ''), clear + '\n' + finding, clear + '\nVerdict: findings',
    clear.replace('Both references use cents', 'TODO'), clear.replace('Rename', '   '),
    '~~~text\n' + clear + '\n~~~', '> ' + clear, review.replace('Total a plain array', 'none')]) {
    const r = validate(bad);
    assert.equal(r.status, 1, bad);
    assert.ok(JSON.parse(r.stdout).errors.length);
  }
});

test('clear, empty and unavailable require evidence, scope and limitations', () => {
  for (const verdict of ['clear', 'empty', 'unavailable']) {
    const s = clear.replace('clear', verdict);
    assert.equal(validate(s).status, 0);
    assert.equal(validate(s.replace('Evidence:', 'Missing:')).status, 1);
    assert.equal(validate(s.replace('Scope:', 'Other:')).status, 1);
    assert.equal(validate(s.replace('Limitations:', 'Other:')).status, 1);
  }
  assert.equal(validate(clear.replace('clear', 'unavailable').replace('No runtime test', 'none')).status, 1);
});

test('file input, strict arguments and no report text in diagnostics', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'saved report.md');
  fs.writeFileSync(file, clear);
  assert.equal(run(['check', 'diff-review', file]).status, 0);
  for (const args of [['show', 'constructor'], ['list', 'extra'], ['check', '../test'], ['check', 'diagnose', '--jsno'],
    ['check', 'diagnose', file, file], ['check', 'diagnose', file + '.absent']]) assert.equal(run(args).status, 2);
  const result = validate('Verdict: sensitive-content');
  assert.doesNotMatch(result.stdout + result.stderr, /sensitive-content/);
});

test('opt-in review hook requests one correction, with fixed diagnostics and no report content', () => {
  const hook = (payload, enabled = '1') => spawnSync(process.execPath, [path.join(root, 'lib/contracts.cjs'), 'stop', 'diff-review'], {
    env: { ...process.env, MOSKILLS_SKILL_CONTRACTS: enabled }, input: JSON.stringify(payload), encoding: 'utf8',
  });
  const event = { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'private-value' };
  const block = JSON.parse(hook(event).stdout);
  assert.equal(block.decision, 'block');
  assert.match(block.reason, /Verdict/);
  assert.doesNotMatch(block.reason, /private-value/);
  for (const r of [hook(event, '0'), hook({}), hook({ ...event, stop_hook_active: true }),
    hook({ ...event, last_assistant_message: review }), hook({ ...event, hook_event_name: 'SessionStart' })]) {
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  }
});

test('behavior scorer counts misses and false alarms separately and fails incomplete reports', () => {
  const { cases, score } = require('../evals/score-reviews.cjs');
  const report = { cases: [...cases()].map(([name, verdict]) => ({
    name, arms: { with: [{ passed: true, graders: [], tracePath: verdict === 'findings' ? review : clear.replace('clear', verdict) }] },
  })) };
  const read = text => text;
  assert.equal(score(report, read).passed, 7);
  const first = name => report.cases.find(c => c.name === name).arms.with[0];
  first('equivalent-test').tracePath = review;
  first('missed-caller').tracePath = clear;
  first('empty-patch').tracePath = 'a guess';
  first('irreversible-migration').passed = false;
  const r = score(report, read);
  assert.deepEqual([r.seeded, r.missed, r.harmless, r.falsePositives, r.invalid, r.passed], [3, 1, 2, 1, 1, 3]);
  assert.throws(() => score({ cases: [] }, read));
  assert.throws(() => score({ ...report, partial: true }, read));
});

test('lessons validate scope and counter and ignore fenced examples', () => {
  const { check } = require('../lib/contracts.cjs');
  const entry = '- Context: CI\n- Mistake: Missing lint\n- Rule: Run lint\n- Seen: 2\n- Scope: personal';
  assert.equal(check('learn', entry).ok, true);
  assert.equal(check('learn', entry.replace('personal', 'global')).ok, false);
  assert.equal(check('learn', entry.replace('Seen: 2', 'Seen: 0')).ok, false);
  assert.equal(check('learn', '```markdown\n' + entry + '\n```').ok, false);
});
