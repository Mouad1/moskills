'use strict';
// Security rules in the managed standard and abuse cases in /tdd. Both are
// text that every agent reads, so the tests pin the rules, keep the section
// short (it loads in every session) and run the STE80 lint on it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { lintText } = require('../lib/ste-lint.cjs');

const root = path.resolve(__dirname, '..');
const base = fs.readFileSync(path.join(root, 'templates/managed/base.md'), 'utf8');
const tdd = fs.readFileSync(path.join(root, 'templates/claude/skills/tdd/SKILL.md'), 'utf8');

function section(text, heading) {
  const start = text.indexOf(`## ${heading}\n`);
  assert.notEqual(start, -1, `missing section: ${heading}`);
  const next = text.indexOf('\n## ', start + 1);
  return text.slice(start, next === -1 ? undefined : next);
}

test('base.md has a short Security section that names each rule', () => {
  const sec = section(base, 'Security');
  const rules = sec.split('\n').filter((l) => l.startsWith('- '));
  assert.ok(rules.length <= 10, `Security has ${rules.length} rules; keep it to 10`);
  for (const phrase of [
    /environment variable/, /client bundle/, /production, test and sandbox/, /smallest permissions/,
    /identity and ownership on the server/, /Deny access by default/, /from the session/,
    /Validate untrusted input on the server/, /SQL, shell commands or HTML/, /generic error/,
    /abuse-case tests of `\/tdd`/, /rotate the key first/,
  ]) assert.match(sec, phrase);
});

test('the Security section names no framework, language or vendor', () => {
  const sec = section(base, 'Security');
  for (const word of ['Supabase', 'Next.js', 'React', 'Zod', 'Express', 'process.env', 'gitleaks', 'Stripe']) {
    assert.equal(sec.includes(word), false, `Security names ${word}`);
  }
});

test('the secret rule lives in Security only, not twice', () => {
  assert.equal(section(base, 'Rules').includes('Secrets come from environment variables'), false);
});

test('tdd lists the four abuse cases and when they apply', () => {
  const abuse = section(tdd, 'Abuse Cases');
  for (const phrase of [/entry point/, /user owns/, /single-use|only once/, /without identity/,
    /user A with the ID of a resource of user B/, /past the UI/, /twice/, /run-state wrap/, /build fails/]) {
    assert.match(abuse, phrase);
  }
  assert.match(section(tdd, 'Steps'), /abuse cases below/);
});

test('the Security section and the abuse cases pass the STE80 lint', () => {
  for (const text of [section(base, 'Security'), section(tdd, 'Abuse Cases')]) {
    assert.deepEqual(lintText(text).filter((x) => x.level === 'error'), []);
  }
});
