'use strict';
// A project that keeps .claude/ out of git has its managed files in one
// checkout only. These tests hold the fix: `moskills sync --local` installs
// and updates the ignored files of a checkout, `moskills notice` and the Git
// post-checkout hook run it, and the Git pre-commit hook runs the guard of
// the moskills install, so it works in every worktree.
// Spec: docs/specs/2026-12-16-automatic-local-sync.md (rules MSK-029 to MSK-044).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'moskills');
const VERSION = fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msk-worktrees-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

// No moskills on PATH: a test that needs the install names it. No git state of
// the caller: this suite can run inside a git hook.
const cleanPath = (process.env.PATH || '').split(path.delimiter)
  .filter(d => d && !fs.existsSync(path.join(d, 'moskills'))).join(path.delimiter);
const home = path.join(scratch, 'home');
fs.mkdirSync(home);
const env = {
  ...process.env,
  PATH: cleanPath,
  HOME: home,
  GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1', MOSKILLS_LOCAL_PLUGIN: '1',
  MOSKILLS_CLAUDE: '/nonexistent/claude', MOSKILLS_SECRET_SCANNER: 'builtin',
};
for (const k of ['MOSKILLS_ROOT', 'MOSKILLS_NO_AUTOSYNC', 'MOSKILLS_DISTRIBUTION', 'MOSKILLS_NO_COMMIT_GATE',
  'MOSKILLS_NO_SECRET_SCAN', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR']) delete env[k];
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, '[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n');

const OFF = { MOSKILLS_NO_AUTOSYNC: '1' };
// The pre-commit hook that moskills 0.12.1 and older installed.
const OLD_HOOK = [
  '#!/usr/bin/env sh', 'set -eu', '',
  'if [ -x .claude/hooks/agent-guard.sh ]; then', '  exec .claude/hooks/agent-guard.sh', 'fi', '',
  'if [ -f .claude/hooks/agent-guard.sh ]; then', '  exec sh .claude/hooks/agent-guard.sh', 'fi', '',
  "printf '%s\\n' 'pre-commit: missing .claude/hooks/agent-guard.sh' >&2", 'exit 1',
].join('\n');

function sh(cwd, file, args, extra = {}) {
  return spawnSync(file, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 120000 });
}
function git(cwd, args, extra = {}) { return sh(cwd, 'git', args, extra); }
function ok(r) { assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`); return r; }
function mos(cwd, args, extra = {}, bin = cli) { return sh(cwd, 'sh', [bin, ...args], extra); }
function read(...p) { return fs.readFileSync(path.join(...p), 'utf8'); }
function has(...p) { return fs.existsSync(path.join(...p)); }
function hooksDir(main) { return path.join(main, '.git', 'hooks'); }
function status(dir) { return ok(git(dir, ['status', '--porcelain', '--ignored'])).stdout; }

// Hash of every file under dir (and of the Git hooks and install path of the clone).
function snapshot(dir, main = dir) {
  const out = {};
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.name === '.git') continue;
      if (e.isDirectory()) walk(f);
      else out[path.relative(dir, f)] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    }
  };
  walk(dir);
  for (const f of ['hooks/pre-commit', 'hooks/post-checkout', 'moskills-root']) {
    const p = path.join(main, '.git', f);
    out['.git/' + f] = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
  }
  return out;
}

// A copy of this install with another VERSION; edit(dir) can change its templates.
function installCopy(version, edit) {
  const dir = path.join(scratch, `install-${version}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(dir);
  for (const f of ['moskills', 'templates', 'lib', 'migrations', 'hooks']) {
    fs.cpSync(path.join(root, f), path.join(dir, f), { recursive: true });
  }
  fs.writeFileSync(path.join(dir, 'VERSION'), version + '\n');
  if (edit) edit(dir);
  return path.join(dir, 'moskills');
}

// A git repository with the standard, one commit before it and one with it.
function project(name, { ignore = ['.claude/', '.agents/', '.opencode/'], initArgs = [], bin = cli, before } = {}) {
  const dir = path.join(scratch, name, 'main');
  fs.mkdirSync(dir, { recursive: true });
  ok(git(dir, ['init', '-q']));
  fs.writeFileSync(path.join(dir, '.gitignore'), ignore.map(l => l + '\n').join(''));
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  ok(git(dir, ['add', '-A']));
  ok(git(dir, ['commit', '-q', '-m', 'first']));
  if (before) before(dir);
  ok(mos(dir, ['init', '--target', dir, ...initArgs], {}, bin));
  ok(git(dir, ['add', '-A']));
  ok(git(dir, ['commit', '-q', '-m', 'install moskills']));
  return dir;
}
function worktree(main, name, extra = {}, from = 'HEAD') {
  const dir = path.join(path.dirname(main), name);
  ok(git(main, ['worktree', 'add', '-q', '-b', name, dir, from], extra));
  return dir;
}
function commitFile(dir, file, text, extra = {}) {
  fs.writeFileSync(path.join(dir, file), text);
  ok(git(dir, ['add', file]));
  return git(dir, ['commit', '-m', `add ${file}`], extra);
}

test('a new worktree gets the managed files', () => {
  const main = project('post-checkout');
  assert.match(read(hooksDir(main), 'post-checkout'), /^# moskills:hook/m);
  const wt = worktree(main, 'wt');
  for (const f of ['.claude/standard/base.md', '.claude/standard/.manifest.sum', '.claude/hooks/agent-guard.sh',
    '.claude/skills/tdd/SKILL.md', '.claude/commands/tdd.md', '.claude/STATE.md']) {
    assert.ok(has(wt, f), `missing ${f}`);
  }
  assert.equal(read(wt, '.claude/standard/.version').trim(), VERSION);
  assert.equal(has(wt, '.claude/settings.local.json'), false, 'a permissions file is never created by an automatic step');
  const d = mos(wt, ['doctor', '--target', wt]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.match(d.stdout, /\bOK\s+v/);
  assert.match(d.stdout, /lock commit-proof: hard/);
  assert.match(d.stdout, /lock secret-scan: hard/);
  assert.match(d.stdout, /local sync: on \(session start and git post-checkout\)/);
});

test('notice installs a missing layer', () => {
  const main = project('notice');
  const wt = worktree(main, 'wt', OFF);
  assert.equal(has(wt, '.claude'), false);
  const n = ok(mos(wt, ['notice', '--target', wt]));
  const lines = n.stdout.trim().split('\n');
  assert.equal(lines.length, 1, n.stdout);
  assert.match(lines[0], new RegExp(`^moskills: installed the managed layer v${VERSION.replace(/\./g, '\\.')} in this checkout \\(\\d+ files\\)\\.$`));
  assert.ok(has(wt, '.claude/standard/base.md'));
  assert.equal(ok(mos(wt, ['notice', '--target', wt])).stdout, '', 'a current checkout gives no line');
  assert.equal(ok(mos(wt, ['doctor', '--target', wt])).status, 0);
});

test('notice --hook tells the agent to read the files it installed', () => {
  const main = project('notice-hook');
  const wt = worktree(main, 'wt', OFF);
  const n = ok(mos(wt, ['notice', '--hook', '--target', wt]));
  const j = JSON.parse(n.stdout);
  assert.match(j.systemMessage, /installed the managed layer/);
  assert.match(j.hookSpecificOutput.additionalContext, /read .*\.claude\/standard\//i);
  assert.equal(j.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.equal(ok(mos(wt, ['notice', '--hook', '--target', wt])).stdout, '');
});

test('sync --local typed by a person installs a missing layer', () => {
  const main = project('typed');
  const wt = worktree(main, 'wt', OFF);
  const r = ok(mos(wt, ['sync', '--local', '--target', wt], OFF));
  assert.match(r.stdout, /^moskills: installed the managed layer/);
  assert.ok(has(wt, '.claude/standard/base.md'));
});

test('automatic steps leave tracked files unchanged', () => {
  const main = project('tracked-unchanged');
  // the trace of the first commit leaves an untracked .moskills/.gitignore in main
  const mainBefore = ok(git(main, ['status', '--porcelain'])).stdout;
  const wt = worktree(main, 'wt', OFF);
  assert.equal(ok(git(wt, ['status', '--porcelain'])).stdout, '');
  ok(mos(wt, ['notice', '--target', wt]));
  assert.equal(ok(git(wt, ['status', '--porcelain'])).stdout, '');
  const wt2 = worktree(main, 'wt2');
  assert.ok(has(wt2, '.claude/standard/base.md'));
  assert.equal(ok(git(wt2, ['status', '--porcelain'])).stdout, '');
  ok(mos(main, ['notice', '--target', main]));
  assert.equal(ok(git(main, ['status', '--porcelain'])).stdout, mainBefore);
});

test('a project that tracks .claude/ gets no file change', () => {
  const main = project('tracked-layer', { ignore: [] });
  const wt = worktree(main, 'wt');
  const before = status(wt);
  const snap = snapshot(wt, main);
  assert.equal(ok(mos(wt, ['notice', '--target', wt])).stdout, '');
  assert.equal(status(wt), before);
  assert.deepEqual(snapshot(wt, main), snap);
  assert.match(mos(wt, ['doctor', '--target', wt]).stdout, /local sync: not used \(the managed layer is tracked in git\)/);
});

test('an older layer is updated', () => {
  const old = installCopy('0.1.0', d => fs.appendFileSync(path.join(d, 'templates/managed/base.md'), '\nold line\n'));
  const main = project('older', { bin: old });
  assert.match(read(main, '.claude/standard/base.md'), /old line/);
  const before = ok(git(main, ['status', '--porcelain'])).stdout;
  const n = ok(mos(main, ['notice', '--target', main], { MOSKILLS_DISTRIBUTION: 'npm' }));
  assert.match(n.stdout, new RegExp(`updated the managed layer of this checkout from v0\\.1\\.0 to v${VERSION.replace(/\./g, '\\.')} \\(\\d+ files?\\)`));
  assert.equal(read(main, '.claude/standard/base.md'), read(root, 'templates/managed/base.md'));
  assert.equal(read(main, '.claude/standard/.version').trim(), VERSION);
  assert.match(read(main, '.moskills.json'), /"version": "0\.1\.0"/, 'the project record waits for a plain sync');
  assert.equal(ok(git(main, ['status', '--porcelain'])).stdout, before);
  const d = mos(main, ['doctor', '--target', main]);
  assert.match(d.stdout, /OUTDATED/);
  assert.doesNotMatch(d.stdout, /(edited|missing) managed file/);
});

test('an edited managed file is kept and counted', () => {
  const old = installCopy('0.1.0', d => fs.appendFileSync(path.join(d, 'templates/managed/base.md'), '\nold line\n'));
  const main = project('edited', { bin: old });
  const edited = path.join(main, '.claude/standard/delegation.md');
  fs.appendFileSync(edited, '\nmy own rule\n');
  const mine = fs.readFileSync(edited, 'utf8');
  const n = ok(mos(main, ['notice', '--target', main], { MOSKILLS_DISTRIBUTION: 'npm' }));
  assert.match(n.stdout, /Kept 1 edited file: run moskills doctor\./);
  assert.equal(fs.readFileSync(edited, 'utf8'), mine);
  assert.equal(read(main, '.claude/standard/base.md'), read(root, 'templates/managed/base.md'));
  assert.match(mos(main, ['doctor', '--target', main]).stdout, /edited managed file: \.claude\/standard\/delegation\.md/);
});

test('a newer layer is not changed', () => {
  const main = project('newer');
  const old = installCopy('0.1.0', d => fs.appendFileSync(path.join(d, 'templates/managed/base.md'), '\nold line\n'));
  const snap = snapshot(main);
  const n = ok(mos(main, ['notice', '--target', main], { MOSKILLS_DISTRIBUTION: 'npm' }, old));
  assert.deepEqual(snapshot(main), snap);
  assert.match(n.stdout, /newer than the CLI/);
  assert.equal(n.stdout.trim().split('\n').length, 1);
});

test('a layer of another major version gets no file change', () => {
  const main = project('major');
  const wt = worktree(main, 'wt', OFF);
  const next = installCopy('9.0.0');
  const snap = snapshot(wt, main);
  const n = ok(mos(wt, ['notice', '--target', wt], { MOSKILLS_DISTRIBUTION: 'npm' }, next));
  assert.deepEqual(snapshot(wt, main), snap);
  assert.match(n.stdout, /run moskills sync/);
  assert.equal(n.stdout.trim().split('\n').length, 1);
  const typed = ok(mos(wt, ['sync', '--local', '--target', wt], {}, next));
  assert.match(typed.stdout, /run moskills sync/);
  assert.deepEqual(snapshot(wt, main), snap);
});

test('a retired file is removed, unless CLAUDE.md still names it', () => {
  const old = installCopy('0.1.0', d => {
    fs.writeFileSync(path.join(d, 'templates/managed/retired.md'), '# retired\n');
    fs.mkdirSync(path.join(d, 'templates/claude/skills/gone'));
    fs.writeFileSync(path.join(d, 'templates/claude/skills/gone/SKILL.md'), '# gone\n');
  });
  const main = project('retired', { bin: old });
  assert.match(read(main, 'CLAUDE.md'), /@\.claude\/standard\/retired\.md/);
  ok(mos(main, ['notice', '--target', main], { MOSKILLS_DISTRIBUTION: 'npm' }));
  assert.equal(has(main, '.claude/skills/gone/SKILL.md'), false);
  assert.equal(has(main, '.claude/skills/gone'), false);
  assert.ok(has(main, '.claude/standard/retired.md'), 'CLAUDE.md imports it until a plain sync');
});

test('a commit in a worktree without managed files lands', () => {
  const main = project('commit-lands');
  const wt = worktree(main, 'wt', OFF);
  assert.equal(has(wt, '.claude'), false);
  const c = commitFile(wt, 'a.txt', 'plain text\n');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.doesNotMatch(c.stderr, /missing \.claude\/hooks\/agent-guard\.sh/);
  const blocked = commitFile(wt, 'b.txt', 'TODO: implement later\n');
  assert.notEqual(blocked.status, 0, 'the guard of the install still checks the commit');
  assert.match(blocked.stdout + blocked.stderr, /blocked placeholder phrase/);
});

test('a secret is refused in a worktree without managed files', () => {
  const main = project('secret');
  const wt = worktree(main, 'wt', OFF);
  const secret = 'sk_' + 'live_' + 'Ab1'.repeat(9);
  const c = commitFile(wt, 'config.js', `const key = "${secret}";\n`);
  assert.notEqual(c.status, 0, c.stdout + c.stderr);
  assert.match(c.stdout + c.stderr, /secret/i);
});

test('a checkout without the manifest is not checked', () => {
  const main = project('no-manifest');
  const first = ok(git(main, ['rev-list', '--max-parents=0', 'HEAD'])).stdout.trim();
  const wt = worktree(main, 'wt', {}, first);
  assert.equal(has(wt, '.moskills.json'), false);
  assert.equal(has(wt, '.claude'), false, 'no manifest: the post-checkout hook installs nothing');
  const c = commitFile(wt, 'a.txt', 'TODO: implement later\n');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.doesNotMatch(c.stdout + c.stderr, /agent-guard|moskills/);
  assert.equal(ok(mos(wt, ['notice', '--target', wt])).stdout, '');
  assert.equal(has(wt, '.claude'), false);
});

test('install not found: warn and pass', () => {
  const main = project('no-install');
  const wt = worktree(main, 'wt', OFF);
  fs.rmSync(path.join(main, '.git', 'moskills-root'));
  const c = commitFile(wt, 'a.txt', 'plain text\n');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  const warned = c.stderr.split('\n').filter(l => /moskills/.test(l));
  assert.equal(warned.length, 1, c.stderr);
  assert.match(warned[0], /moskills sync/);
  // with a run in the checkout, proof cannot be checked: refuse
  fs.mkdirSync(path.join(wt, '.moskills', 'runs'), { recursive: true });
  const r = commitFile(wt, 'b.txt', 'plain text\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /proof/);
  // MOSKILLS_ROOT names the install: checked again
  fs.rmSync(path.join(wt, '.moskills'), { recursive: true });
  const again = git(wt, ['commit', '-m', 'b'], { MOSKILLS_ROOT: root });
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.doesNotMatch(again.stderr, /not found/);
});

test('the pre-commit hook runs no file that the checkout names', () => {
  const main = project('no-project-code');
  const wt = worktree(main, 'wt', OFF);
  fs.rmSync(path.join(main, '.git', 'moskills-root'));
  // a project could ship its own "install" and name it in the checkout
  const fake = path.join(wt, 'fake-install');
  fs.mkdirSync(path.join(fake, 'templates/claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(fake, 'templates/claude/hooks/agent-guard.sh'), 'touch "$PWD/ran-project-code"\n');
  fs.mkdirSync(path.join(wt, '.claude/hooks'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.claude/hooks/moskills-root'), fake + '\n');
  const c = commitFile(wt, 'a.txt', 'plain text\n');
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.equal(has(wt, 'ran-project-code'), false);
  assert.match(c.stderr, /install was not found/);
  assert.match(mos(wt, ['doctor', '--target', wt]).stdout, /lock secret-scan: missing \(pre-commit hook cannot find the secret scan/);
});

test('the install path is recorded once for the clone', () => {
  const main = project('root-file');
  assert.equal(read(main, '.git', 'moskills-root').trim(), root);
  const wt = worktree(main, 'wt', OFF);
  const d = mos(wt, ['doctor', '--target', wt]);
  assert.match(d.stdout, /lock secret-scan: hard/, 'the hook finds the install from a worktree without managed files');
});

test('sync replaces an old moskills hook', () => {
  assert.equal(crypto.createHash('sha256').update(OLD_HOOK).digest('hex'),
    '2478edcba062e99bdf13aaa9aa934c459bb6a72e0e59f6770262e31bfe534fd3', 'OLD_HOOK is the 0.12.1 template');
  const main = project('old-hook', { initArgs: ['--no-hooks'] });
  fs.writeFileSync(path.join(main, '.moskills.json'), read(main, '.moskills.json').replace(/\s*"hooks": false,?/, ''));
  fs.mkdirSync(hooksDir(main), { recursive: true });
  fs.writeFileSync(path.join(hooksDir(main), 'pre-commit'), OLD_HOOK, { mode: 0o755 });
  const d = mos(main, ['doctor', '--target', main]);
  assert.notEqual(d.status, 0, d.stdout);
  assert.match(d.stdout, /old pre-commit hook: it refuses commits in a worktree without managed files; run moskills sync/);
  ok(mos(main, ['sync', '--target', main]));
  assert.equal(read(hooksDir(main), 'pre-commit'), read(root, 'templates/claude/hooks/pre-commit'));
  assert.ok(fs.statSync(path.join(hooksDir(main), 'pre-commit')).mode & 0o100, 'executable');
  assert.equal(read(hooksDir(main), 'post-checkout'), read(root, 'templates/claude/hooks/post-checkout'));
});

test('the local sync replaces an old moskills hook too', () => {
  const main = project('old-hook-local');
  fs.writeFileSync(path.join(hooksDir(main), 'pre-commit'), OLD_HOOK, { mode: 0o755 });
  ok(mos(main, ['notice', '--target', main]));
  assert.equal(read(hooksDir(main), 'pre-commit'), read(root, 'templates/claude/hooks/pre-commit'));
});

test('a hook that moskills did not write is kept', () => {
  const custom = '#!/bin/sh\n# my own hook\nexit 0\n';
  const main = project('foreign-hook', {
    before: dir => {
      fs.mkdirSync(hooksDir(dir), { recursive: true });
      for (const h of ['pre-commit', 'post-checkout']) fs.writeFileSync(path.join(hooksDir(dir), h), custom, { mode: 0o755 });
    },
  });
  ok(mos(main, ['sync', '--target', main]));
  ok(mos(main, ['notice', '--target', main]));
  const wt = worktree(main, 'wt');
  ok(mos(wt, ['notice', '--target', wt]));
  for (const h of ['pre-commit', 'post-checkout']) assert.equal(read(hooksDir(main), h), custom);
  assert.match(mos(wt, ['doctor', '--target', wt]).stdout, /local sync: on \(session start only; no moskills post-checkout hook\)/);
});

test('a hooks folder set by core.hooksPath inside the working tree gets no file', () => {
  const main = project('hooks-path', { before: dir => ok(git(dir, ['config', 'core.hooksPath', '.githooks'])) });
  ok(mos(main, ['sync', '--target', main]));
  ok(mos(main, ['notice', '--target', main]));
  assert.equal(has(main, '.githooks'), false);
  assert.equal(has(hooksDir(main), 'pre-commit'), false);
});

test('no-hooks is recorded and kept', () => {
  const main = project('no-hooks', { initArgs: ['--no-hooks'] });
  assert.equal(JSON.parse(read(main, '.moskills.json')).hooks, false);
  ok(mos(main, ['sync', '--target', main]));
  assert.equal(JSON.parse(read(main, '.moskills.json')).hooks, false, 'sync keeps the line');
  ok(mos(main, ['notice', '--target', main]));
  const wt = worktree(main, 'wt');
  ok(mos(wt, ['notice', '--target', wt]));
  assert.ok(has(wt, '.claude/standard/base.md'), 'the session start still installs the files');
  for (const h of ['pre-commit', 'post-checkout']) assert.equal(has(hooksDir(main), h), false, h);
  ok(mos(main, ['init', '--target', main, '--with-hooks']));
  assert.equal('hooks' in JSON.parse(read(main, '.moskills.json')), false);
  for (const h of ['pre-commit', 'post-checkout']) assert.ok(has(hooksDir(main), h), h);
});

test('the choices --no-opencode-plugin and --no-antigravity-hooks are recorded and kept', () => {
  const main = project('opt-outs', { initArgs: ['--opencode', '--no-opencode-plugin', '--antigravity', '--no-antigravity-hooks'] });
  const m = JSON.parse(read(main, '.moskills.json'));
  assert.equal(m.opencode_plugin, false);
  assert.equal(m.antigravity_hooks, false);
  ok(mos(main, ['sync', '--target', main]));
  const wt = worktree(main, 'wt');
  for (const dir of [main, wt]) {
    assert.ok(has(dir, '.opencode/commands'), 'commands stay');
    assert.equal(has(dir, '.opencode/plugins/moskills/index.js'), false);
    assert.ok(has(dir, '.agents/rules'), 'rules stay');
    assert.equal(has(dir, '.agents/hooks.json'), false);
  }
  ok(mos(main, ['sync', '--target', main, '--opencode', '--antigravity']));
  const again = JSON.parse(read(main, '.moskills.json'));
  assert.equal('opencode_plugin' in again, false);
  assert.equal('antigravity_hooks' in again, false);
  assert.ok(has(main, '.opencode/plugins/moskills/index.js'));
});

test('doctor counts the worktrees', () => {
  const main = project('doctor');
  const first = ok(git(main, ['rev-list', '--max-parents=0', 'HEAD'])).stdout.trim();
  worktree(main, 'current');
  const bare = worktree(main, 'bare', OFF);
  const none = worktree(main, 'none', {}, first);
  const d = mos(main, ['doctor', '--target', main]);
  assert.match(d.stdout, /worktrees: 4 checkouts: 2 current, 1 without managed files, 1 without \.moskills\.json\n/);
  assert.ok(d.stdout.includes(`worktree ${bare}: no managed files (installed at the next session start)`), d.stdout);
  assert.ok(d.stdout.includes(`worktree ${none}: no .moskills.json (branch none)`), d.stdout);
  assert.equal((d.stdout.match(/ worktree \//g) || []).length, 2, 'one line for each checkout that is not current');
});

test('doctor exit code ignores the other worktrees', () => {
  const main = project('doctor-exit');
  worktree(main, 'bare', OFF);
  const d = mos(main, ['doctor', '--target', main]);
  assert.equal(d.status, 0, d.stdout + d.stderr);
  assert.match(d.stdout, /1 without managed files/);
  const alone = project('doctor-alone');
  assert.doesNotMatch(mos(alone, ['doctor', '--target', alone]).stdout, /worktrees:/, 'one checkout: no worktree lines');
});

test('doctor names a worktree whose layer is older', () => {
  const main = project('doctor-older');
  const wt = worktree(main, 'wt');
  fs.writeFileSync(path.join(wt, '.claude/standard/.version'), '0.1.0\n');
  const d = mos(main, ['doctor', '--target', main]);
  assert.match(d.stdout, /worktrees: 2 checkouts: 1 current, 1 older\n/);
  assert.ok(d.stdout.includes(`worktree ${wt}: managed layer v0.1.0 (updated at the next session start)`), d.stdout);
});

test('the off switch stops both triggers', () => {
  const main = project('off');
  const wt = worktree(main, 'wt', OFF);
  assert.equal(has(wt, '.claude'), false, 'post-checkout');
  assert.equal(ok(mos(wt, ['notice', '--target', wt], OFF)).stdout, '');
  assert.equal(has(wt, '.claude'), false, 'notice');
  assert.match(mos(main, ['doctor', '--target', main], OFF).stdout, /local sync: off \(MOSKILLS_NO_AUTOSYNC=1\)/);
});

test('the npm launcher passes sync --local through', () => {
  const main = project('launcher');
  const wt = worktree(main, 'wt', OFF);
  const r = ok(sh(wt, process.execPath, [path.join(root, 'bin/moskills.cjs'), 'sync', '--local', '--target', wt]));
  assert.match(r.stdout, /^moskills: installed the managed layer/);
  assert.equal(has(wt, '.agents'), false, 'no --agents added');
  assert.equal(ok(git(wt, ['status', '--porcelain'])).stdout, '');
});

test('the init text matches the CLI default for hooks', () => {
  for (const f of ['commands/moskills-init.md', 'docs/examples/node-project.md', 'docs/examples/python-project.md',
    'migrations/README.md', 'docs/testing-from-a-to-z.md', 'bin/moskills.cjs']) {
    assert.doesNotMatch(read(root, f), /--with-hooks/, `${f} presents --with-hooks`);
  }
  assert.match(read(root, 'commands/moskills-init.md'), /--no-hooks/);
  const help = ok(mos(root, ['sync', '--help'])).stdout;
  assert.match(help, /sync\s+--local/);
  assert.match(help, /MOSKILLS_NO_AUTOSYNC/);
});
