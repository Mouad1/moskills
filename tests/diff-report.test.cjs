'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const cli = path.resolve(__dirname, '../lib/run-state-cli.cjs');

function project(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills diff '));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const opts = { cwd, encoding: 'utf8', env: { ...process.env, MOSKILLS_NO_TRACE: '1' } };
  const git = (...args) => execFileSync('git', args, opts).trim();
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], opts);
  const write = (file, s) => fs.writeFileSync(path.join(cwd, file), s);
  const report = (...args) => JSON.parse(run('diff-report', '--json', ...args));
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  write('.gitignore', '.moskills/\n');
  write('price.js', 'module.exports = 1;\n');
  write('price.test.js', 'assert.equal(price(), 1);\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  return { cwd, git, write, run, report, opts };
}

test('merge base excludes upstream changes and keeps all local layers separate', t => {
  const { git, write, report, run } = project(t);
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'upstream');
  write('other', 'upstream');
  git('add', '.');
  git('commit', '-qm', 'upstream');
  git('checkout', '-qb', 'feature', base);
  git('rm', 'price.test.js');
  git('commit', '-qm', 'test removed');
  write('price.js', 'staged');
  git('add', 'price.js');
  write('price.js', 'module.exports = 1;\n');
  write('new file.md', 'untracked');
  const r = report('--base', 'upstream');
  assert.equal(r.mergeBase, base);
  assert.equal(r.run, null);
  assert.deepEqual(r.files.map(f => f.path), ['new file.md', 'price.js', 'price.test.js']);
  assert.deepEqual(r.files.map(f => f.layers), [['untracked'], ['staged', 'unstaged'], ['branch']]);
  assert.ok(r.files[2].signals.includes('gate lines removed'));
  assert.equal(report().files.length, 2);
  assert.match(run('diff-report', '--base', 'upstream'), /No run/);
});

test('maps live hashes, never command output or user acceptance text, and never modifies proof', t => {
  const { cwd, write, run, report } = project(t);
  write('price.js', 'module.exports = 2;\n');
  write('other.js', 'untested');
  run('init', '--id', 'prices', '--goal', 'pricing', '--scope', 'price.js', '--tasks', 'total');
  run('wrap', '--id', 'prices', '--task', 'task-1', '--auto-complete', '--', 'node', '-p', '123456789');
  run('accept', '--id', 'prices', '--by', 'private-name');
  const file = path.join(cwd, '.moskills/runs/prices/evidence/check-task-1.json');
  const evidence = JSON.parse(fs.readFileSync(file, 'utf8'));
  evidence.cwd = cwd;
  const before = JSON.stringify(evidence);
  fs.writeFileSync(file, before);
  const r = report();
  assert.equal(r.run.id, 'prices');
  assert.equal(r.run.done, true);
  assert.deepEqual(r.files.map(f => f.checks), [[], ['check-task-1']]);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  for (const text of [JSON.stringify(r), run('diff-report')]) assert.doesNotMatch(text, /123456789|private-name/);
  write('price.js', 'module.exports = 3;\n');
  const stale = report();
  assert.equal(stale.run.done, false);
  assert.equal(stale.run.checks[0].state, 'stale');
  assert.deepEqual(stale.files[1].checks, []);
  assert.throws(() => run('wrap', '--id', 'prices', '--task', 'task-1', '--', 'node', '-e', 'process.exit(1)'));
  assert.equal(report().run.checks[0].state, 'failed');
  fs.unlinkSync(file);
  assert.equal(report().run.checks[0].state, 'missing');
});

test('explicit invalid inputs fail and a clean checkout reports zero paths', t => {
  const { opts, report } = project(t);
  assert.deepEqual(report().files, []);
  for (const args of [['--base'], ['--base', 'no-such-ref'], ['--id', 'absent'], ['--id', '../other'], ['--bas', 'HEAD'], ['main']]) {
    const r = spawnSync(process.execPath, [cli, 'diff-report', ...args], opts);
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.stdout, '');
  }
});

test('unusual path names stay data in Markdown and round-trip in JSON', { skip: process.platform === 'win32' }, t => {
  const { run, report, write } = project(t);
  const file = 'one\n## forged\t<details>';
  write(file, 'content');
  assert.equal(report().files[0].path, file);
  assert.doesNotMatch(run('diff-report'), /^## forged/m);
});

test('PR mode compares proof with committed bytes and omits local-only files', t => {
  const { git, write, run, report } = project(t);
  const base = git('rev-parse', 'HEAD');
  write('price.js', 'module.exports = 2;\n');
  git('add', 'price.js');
  git('commit', '-qm', 'change price');
  run('init', '--goal', 'pricing', '--scope', 'price.js', '--tasks', 'total');
  const wrap = () => run('wrap', '--task', 'task-1', '--auto-complete', '--', 'node', '-p', '1');
  wrap();
  write('private.txt', 'local');
  write('price.js', 'module.exports = 3;\n');
  git('add', 'price.js');
  const pr = () => report('--pr', '--base', base);
  assert.equal(pr().snapshot, 'HEAD');
  assert.deepEqual(pr().files.map(f => f.path), ['price.js']);
  assert.deepEqual(pr().files[0].checks, ['check-task-1']);
  assert.equal(report('--base', base).run.checks[0].state, 'stale');
  wrap();
  assert.equal(pr().run.checks[0].state, 'stale');
  assert.deepEqual(pr().files[0].checks, []);
  assert.doesNotMatch(run('diff-report', '--base', base, '--pr'), /private.txt|finished/);
  assert.throws(() => run('diff-report', '--pr'), /--base/);
});

test('PR mode scopes a nested project and distinguishes checks without hashes', t => {
  const { cwd, git, write, run, report } = project(t);
  const base = git('rev-parse', 'HEAD');
  fs.mkdirSync(path.join(cwd, 'app'));
  write('app/001.sql', 'select 1;');
  write('unrelated.txt', 'outside');
  git('add', '.');
  git('commit', '-qm', 'migration');
  const target = ['--target', path.join(cwd, 'app')];
  run('init', ...target, '--goal', 'pricing', '--tasks', 'total');
  run('wrap', ...target, '--task', 'task-1', '--auto-complete', '--', 'node', '-p', '1');
  const pr = () => report(...target, '--base', base, '--pr');
  assert.equal(pr().run.checks[0].state, 'unbound');
  run('wrap', ...target, '--task', 'task-1', '--files', '001.sql', '--auto-complete', '--', 'node', '-p', '1');
  assert.deepEqual(pr().files, [{ path: '001.sql', layers: ['branch'], signals: ['check rollback'], checks: ['check-task-1'] }]);
});
