'use strict';
// Release page text from CHANGELOG.md (lib/release-notes.cjs), the workflow
// that publishes it, and the release check that refuses a version without it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const rn = require('../lib/release-notes.cjs');

const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills release-notes '));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const CHANGELOG = [
  '# Changelog', '',
  '## Unreleased', '',
  '### Highlights', '',
  '#### 1. Secret check', '',
  '- **What it does:** refuses a commit with a key.', '',
  '### Added', '',
  '- **secret-scan:** new command.', '',
  '## 1.2.0', '',
  '### Fixed', '',
  '- **doctor:** no crash.', '',
  '```markdown', '## not a heading', '```', '',
  '## [1.1.0] - 2026-01-02', '',
  '- Old style bullet.', '',
].join('\n');

function repo(name, { pkg, tags = [] } = {}) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
  if (pkg) fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  const cmds = ['git init -q', 'git config user.email t@example.com', 'git config user.name t', 'git config commit.gpgsign false',
    'git config tag.gpgsign false', 'git add -A', 'git commit -qm init',
    'git remote add origin https://github.com/acme/widget.git', ...tags.map((t) => `git tag ${t}`)];
  const r = spawnSync('sh', ['-c', cmds.join(' && ')], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

const env = { ...process.env, GITHUB_REPOSITORY: '', MOSKILLS_NPM_PUBLISHED: 'yes' };

test('a section runs from its heading to the next version heading, past code fences', () => {
  assert.equal(rn.sectionBody(CHANGELOG, '1.2.0'), '### Fixed\n\n- **doctor:** no crash.\n\n```markdown\n## not a heading\n```');
  assert.equal(rn.sectionBody(CHANGELOG, 'v1.1.0'), '- Old style bullet.');
  assert.equal(rn.sectionBody(CHANGELOG, '9.9.9'), null);
});

test('headings move up one level, except inside code fences', () => {
  assert.equal(rn.promoteHeadings('### Added\n#### 1. X\n```\n### keep\n```'), '## Added\n### 1. X\n```\n### keep\n```');
});

test('the release body adds the install line and the compare link', () => {
  const dir = repo('footer', { pkg: { name: 'widget', version: '1.2.0', bin: { widget: 'x' } }, tags: ['v1.1.0', 'v1.2.0'] });
  const body = rn.releaseBody(CHANGELOG, '1.2.0', { cwd: dir, env });
  assert.match(body, /^## Fixed/);
  assert.match(body, /npm install -g widget@1\.2\.0/);
  assert.match(body, /compare\/v1\.1\.0\.\.\.v1\.2\.0/);
});

test('a version that npm does not have says so instead of an install line', () => {
  const dir = repo('unpublished', { pkg: { name: 'widget', version: '1.2.0', bin: { widget: 'x' } }, tags: ['v1.1.0', 'v1.2.0'] });
  const body = rn.releaseBody(CHANGELOG, '1.2.0', { cwd: dir, env: { ...env, MOSKILLS_NPM_PUBLISHED: 'no' } });
  assert.equal(body.includes('npm install'), false);
  assert.match(body, /\*\*Not on npm:\*\* widget 1\.2\.0 was not published/);
});

test('a private package gets no install line, and a first tag gets no compare link', () => {
  const dir = repo('private', { pkg: { name: 'app', version: '1.1.0', private: true }, tags: ['v1.1.0'] });
  const body = rn.releaseBody(CHANGELOG, '1.1.0', { cwd: dir, env });
  assert.equal(body.includes('npm'), false);
  assert.equal(body.includes('compare/'), false);
});

test('--check exits 1 for a missing version and names the fix', () => {
  const dir = repo('check');
  const ok = spawnSync(process.execPath, [path.join(root, 'lib/release-notes.cjs'), '1.2.0', '--check'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(ok.status, 0);
  const bad = spawnSync(process.execPath, [path.join(root, 'lib/release-notes.cjs'), '2.0.0', '--check'], { cwd: dir, encoding: 'utf8', env });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Add a "## 2\.0\.0" section/);
});

test('--cut renames Unreleased, starts a new one, and refuses an empty or existing section', () => {
  const out = rn.cut(CHANGELOG, '1.3.0');
  assert.match(out, /## Unreleased\n\n## 1\.3\.0\n\n### Highlights/);
  assert.equal(rn.sectionBody(out, 'Unreleased'), '');
  assert.throws(() => rn.cut(out, '1.4.0'), /empty/);
  assert.throws(() => rn.cut(CHANGELOG, '1.2.0'), /already has a section/);
});

test('versions compare by number, not by text', () => {
  assert.ok(rn.compareVersions('v0.10.0', 'v0.9.4') > 0);
  assert.ok(rn.compareVersions('1.2.0', '1.2.0') === 0);
});

test('the moskills CHANGELOG has a section for VERSION', () => {
  const v = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
  assert.notEqual(rn.sectionBody(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), v), null);
});

test('the workflow publishes on each tag, reads the tag from env, and the release check runs --check', () => {
  const wf = fs.readFileSync(path.join(root, '.github/workflows/release-notes.yml'), 'utf8');
  assert.match(wf, /tags: \['v\*'\]/);
  assert.match(wf, /workflow_dispatch/);
  assert.match(wf, /contents: write/);
  assert.match(wf, /lib\/release-notes\.cjs "\$\{TAG#v\}"/);
  assert.match(wf, /gh release edit "\$TAG"/);
  assert.match(wf, /gh release create "\$TAG" --verify-tag/);
  for (const line of wf.split('\n').filter((l) => /^\s+(run:|gh |if |node )/.test(l))) {
    assert.equal(/\$\{\{/.test(line), false, `expression pasted into a script line: ${line.trim()}`);
  }
  const check = fs.readFileSync(path.join(root, '.github/workflows/release-check.yml'), 'utf8');
  assert.match(check, /release-notes\.cjs "\$\(cat VERSION\)" --check/);
});

test('the standard asks for an Unreleased entry, and the npm launcher runs the command', () => {
  const base = fs.readFileSync(path.join(root, 'templates/managed/base.md'), 'utf8');
  assert.match(base, /`## Unreleased` in `CHANGELOG\.md`/);
  assert.match(base, /Highlights entry/);
  const r = spawnSync(process.execPath, [path.join(root, 'bin/moskills.cjs'), 'release-notes', '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /release text, taken from CHANGELOG\.md/);
});
