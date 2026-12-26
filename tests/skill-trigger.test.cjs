'use strict';
// Skill descriptions are what Claude Code matches. gatekeeper and handoff must
// say what they do and when to use them (third person, concrete phrases, a bit
// pushy), and the managed standard must send those phrases to the skill.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');

function description(rel) {
  const skill = fs.readFileSync(path.join(root, rel), 'utf8');
  const found = skill.match(/^description: "(.*)"$/m);
  assert.ok(found, `${rel} needs a one-line double-quoted description`);
  return found[1].replace(/\\"/g, '"');
}

function assertTrigger(rel, phrases) {
  const text = description(rel);
  assert.ok(text.length <= 1024, `${rel} description is ${text.length} chars`);
  assert.doesNotMatch(text, /^Use when\b/, `${rel} must lead with what it does, in third person`);
  assert.doesNotMatch(text, /\b(I|you|your)\b/i, `${rel} description must stay in third person`);
  assert.match(text, /Use when/);
  assert.match(text, /even if/);
  for (const phrase of phrases) assert.match(text, new RegExp(phrase.replace(/[?]/g, '\\?')));
}

test('gatekeeper description triggers on done and ship questions', () => {
  assertTrigger('templates/claude/skills/gatekeeper/SKILL.md', [
    'Is the module done\\?', 'is X done', 'can we ship'
  ]);
  assert.match(description('templates/claude/skills/gatekeeper/SKILL.md'), /passed, failed, unknown/);
});

test('gatekeeper description stays quiet on questions about what done means', () => {
  // evals/triggers/collision-question-not-gatekeeper fired gatekeeper 2 of 3 runs.
  assert.match(description('templates/claude/skills/gatekeeper/SKILL.md'), /Not for questions about what done means/);
});

test('diagnose description triggers on failures and why-questions', () => {
  assertTrigger('templates/claude/skills/diagnose/SKILL.md', [
    'test fails', 'stack trace', 'build breaks', 'asks why something fails'
  ]);
  assert.match(description('templates/claude/skills/diagnose/SKILL.md'), /Not for building a new feature; use tdd/);
});

test('gatekeeper description triggers on make-sure-it-passes requests', () => {
  assert.match(description('templates/claude/skills/gatekeeper/SKILL.md'), /make sure everything passes before a merge, a PR or a release/);
});

test('handoff description triggers on resume and continue phrases', () => {
  assertTrigger('templates/claude/skills/handoff/SKILL.md', [
    'resume', 'pick up where we left off', 'continue from last session'
  ]);
  assert.match(description('templates/claude/skills/handoff/SKILL.md'), /next step/);
});

test('council-loop description triggers on council and multi-model review phrases', () => {
  assertTrigger('templates/claude/skills/council-loop/SKILL.md', [
    'council', 'council loop', 'multi-model review'
  ]);
  assert.match(description('templates/claude/skills/council-loop/SKILL.md'), /until all reviewers agree/);
});

test('writing-skills description triggers on skill creation phrases', () => {
  assertTrigger('templates/claude/skills/writing-skills/SKILL.md', [
    'creating new skills', 'editing existing skills', 'formalizing repeatable workflows'
  ]);
  assert.match(description('templates/claude/skills/writing-skills/SKILL.md'), /Test-Driven Development/);
  // when_to_use is what wins against superpowers:writing-skills (issue #90)
  const skill = fs.readFileSync(path.join(root, 'templates/claude/skills/writing-skills/SKILL.md'), 'utf8');
  assert.match(skill, /^when_to_use: ".*Write a new skill.*"$/m);
});

test('playground description triggers on interactive comparison phrases and yields design to preview', () => {
  assertTrigger('templates/claude/skills/playground/SKILL.md', [
    'sliders', 'trade-off', 'let me play with', '.moskills/scratch/', 'rung 3'
  ]);
  assert.match(description('templates/claude/skills/playground/SKILL.md'), /^Builds one throwaway HTML page/);
  assert.match(description('templates/claude/skills/playground/SKILL.md'), /Not for designing a feature or app screens; that is \/preview/);
  const skill = fs.readFileSync(path.join(root, 'templates/claude/skills/playground/SKILL.md'), 'utf8');
  assert.match(skill, /^Primary goal: /m);
  assert.match(skill, /-mtime \+7 -delete/, 'prunes scratch pages older than 7 days');
  assert.match(skill, /no network/i);
  const plugin = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8'));
  assert.ok(plugin.skills.includes('./templates/claude/skills/playground'), 'plugin.json registers the skill');
  assert.match(fs.readFileSync(path.join(root, 'templates/claude/commands/playground.md'), 'utf8'), /`playground` skill/);
});

test('evolvebook description triggers on book commands and grow phrases', () => {
  assertTrigger('templates/claude/skills/evolvebook/SKILL.md', [
    '/evolvebook', 'add this as a good example', 'never do X again', 'EVOLVEBOOKS.md', '3 times without a book'
  ]);
  assert.match(description('templates/claude/skills/evolvebook/SKILL.md'), /^Keeps one guide per kind of job/);
});

test('evolvebook book template leads with what the book does', () => {
  const tpl = fs.readFileSync(path.join(root, 'templates/claude/skills/evolvebook/book/SKILL.md.tpl'), 'utf8');
  const found = tpl.match(/^description: "(.*)"$/m);
  assert.ok(found, 'book template needs a one-line double-quoted description');
  assert.doesNotMatch(found[1], /^Use when\b/);
  assert.match(found[1], /Use when \{\{use_when\}\}, even if/);
  assert.match(tpl, /^Primary goal: \{\{purpose\}\}$/m);
});

// The requests that went to a superpowers skill or to no skill in the before
// table of docs/evals.md: an idea, "add a feature", "write the implementation
// plan", "build it task by task", a bug, "wrap up this branch", a correction.
// The description of the moskills skill for each one leads with the action
// and names the request.
const SK = (name) => `templates/claude/skills/${name}/SKILL.md`;

test('preview leads with the action and names an idea and a feature request', () => {
  assertTrigger(SK('preview'), ['has an idea', 'add a feature', 'not sure yet what']);
  assert.match(description(SK('preview')), /^Turns an idea or a feature request into a written spec before any code/);
  assert.ok(description(SK('preview')).length <= 500);
});

test('align-intent leads with the action', () => {
  assertTrigger(SK('align-intent'), ['requirements, scope or success criteria are unclear', 'non-goals']);
  assert.match(description(SK('align-intent')), /^Makes a request checkable before coding/);
  assert.ok(description(SK('align-intent')).length <= 500);
});

test('modular-build names the implementation plan and a task-by-task build', () => {
  assertTrigger(SK('modular-build'), ['asks for the implementation plan', 'task by task', 'part by part']);
  assert.match(description(SK('modular-build')), /^Writes the implementation plan as an ordered list of modules and builds them one at a time/);
  assert.ok(description(SK('modular-build')).length <= 500);
});

test('tdd leads with a verb and names a task-by-task build', () => {
  assertTrigger(SK('tdd'), ['build it task by task', 'once a plan is approved', 'even if the user never mentions tests']);
  assert.match(description(SK('tdd')), /^Builds code test-first \(red, green, refactor\)/);
  assert.match(description(SK('tdd')), /Not for finding the cause of an unknown failure; use diagnose/);
});

test('diagnose names a thing that worked before and now throws', () => {
  assertTrigger(SK('diagnose'), ['worked before now throws an error', 'tests that passed before are now red', 'regression after a change or deploy']);
});

test('gatekeeper names the request to wrap up or finish a branch', () => {
  assertTrigger(SK('gatekeeper'), ['wrap up, close out or finish a branch', 'Is the module done?']);
});

test('learn names a correction that was given before', () => {
  assertTrigger(SK('learn'), ['said before', 'twice already', 'never do X']);
  assert.match(description(SK('learn')), /^Turns a correction into a rule/);
});

test('managed sections send done and resume phrases to the skills', () => {
  const base = fs.readFileSync(path.join(root, 'templates/managed/base.md'), 'utf8');
  const protocol = fs.readFileSync(path.join(root, 'templates/managed/session-protocol.md'), 'utf8');
  const hook = fs.readFileSync(path.join(root, 'moskills'), 'utf8');
  for (const phrase of ['Is the module done?', 'is X done', 'can we ship',
    'pick up where we left off', 'continue from last session']) {
    assert.match(base, new RegExp(phrase.replace(/[?]/g, '\\?')));
    assert.match(protocol, new RegExp(phrase.replace(/[?]/g, '\\?')));
  }
  assert.match(base, /Gatekeeper skill/);
  assert.match(base, /do not answer from the Run proof block or run-state alone/);
  assert.match(base, /Handoff skill/);
  assert.match(base, /not the reply/);
  assert.match(protocol, /invoke the handoff skill/i);
  assert.match(protocol, /invoke the gatekeeper skill/i);
  assert.match(protocol, /run-state resume/);
  assert.match(hook, /gatekeeper skill/);
  assert.match(hook, /handoff skill/);
});

test('diff-review covers one review and leaves completion to gatekeeper', () => {
  assertTrigger(SK('diff-review'), ['review this diff', 'review a supplied patch', 'bugs could still slip through', 'gatekeeper', 'council-loop']);
  const skill = fs.readFileSync(path.join(root, SK('diff-review')), 'utf8');
  for (const phrase of ['diff-report', 'file:line', 'untrusted', 'read-only', 'Regression test', 'contract check diff-review']) {
    assert.ok(skill.includes(phrase), phrase);
  }
  const plugin = require('../.claude-plugin/plugin.json');
  assert.ok(plugin.skills.includes('./templates/claude/skills/diff-review'));
  assert.ok(!fs.existsSync(path.join(root, 'templates/claude/commands/diff-review.md')));
  for (const dir of plugin.commands) {
    for (const skillDir of plugin.skills) {
      const command = path.join(root, dir, path.basename(skillDir) + '.md');
      assert.ok(!fs.existsSync(command), command + ' shadows a plugin skill');
    }
  }
});

test('skill-size inventories every installed skill once, separates frontmatter and enforces a chosen budget', () => {
  const { spawnSync } = require('node:child_process');
  const cli = path.join(root, 'evals/skill-size.cjs');
  const run = (...args) => spawnSync(process.execPath, [cli, '--json', ...args], { encoding: 'utf8' });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const { skills, totals } = JSON.parse(result.stdout);
  const installed = fs.readdirSync(path.join(root, 'templates/claude/skills'), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  assert.deepEqual(skills.map(s => s.name).sort(), installed);
  let bytes = 0;
  for (const row of skills) {
    const source = fs.readFileSync(path.join(root, SK(row.name)), 'utf8');
    const header = Buffer.from(source).subarray(0, row.frontmatter).toString();
    assert.match(header, /^---\r?\nname: /);
    assert.equal(header.match(/^---\r?\n/gm).length, 2);
    assert.ok(header.endsWith('---\n') || header.endsWith('---\r\n'));
    assert.equal(row.frontmatter + row.body, Buffer.byteLength(source));
    bytes += row.frontmatter;
  }
  assert.equal(totals.frontmatter, bytes);
  assert.equal(run('--max-frontmatter', String(bytes)).status, 0);
  assert.equal(run('--max-frontmatter', String(bytes - 1)).status, 1);
  assert.equal(run('--max-frontmatter', 'oops').status, 2);
});
