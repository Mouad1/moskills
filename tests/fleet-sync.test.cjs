'use strict';
// moskills fleet sync: one pull request per project that is behind (spec 2026-12-20-fleet-sync-prs).
// Remotes are local bare repositories (MOSKILLS_FLEET_GIT_BASE); `gh` is a fake that logs each call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VERSION = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const FLEET = path.join(ROOT, 'lib', 'fleet.cjs');
const BRANCH = `chore/moskills-sync-v${VERSION}`;
const OLD = '0.9.0';

const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(a) + '\\n');
const s = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
const get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
const save = () => fs.writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify(s));
if (a[0] === 'auth' && a[1] === 'status') process.exit(s.authOk === false ? 1 : 0);
if (a[0] === 'auth' && a[1] === 'git-credential') process.exit(0);
if (a[0] === 'pr' && a[1] === 'list') {
  const prs = (s.prs[get('-R')] || []).filter(p => p.headRefName === get('--head'));
  process.stdout.write(JSON.stringify(prs));
  process.exit(0);
}
if (a[0] === 'pr' && a[1] === 'create') {
  const repo = get('-R');
  if (s.alreadyExists) {
    const list = s.prs[repo] = s.prs[repo] || [];
    list.push({ number: 7, state: 'OPEN', mergedAt: null, url: 'https://github.com/' + repo + '/pull/7',
      headRefName: get('--head'), headRepositoryOwner: { login: repo.split('/')[0] } });
    save();
    process.stderr.write('a pull request for branch "' + get('--head') + '" into branch "main" already exists:\\n');
    process.exit(1);
  }
  if (a.includes('--draft') && s.refuseDraft) {
    process.stderr.write('GraphQL: Draft pull requests are not supported in this repository. (createPullRequest)\\n');
    process.exit(1);
  }
  const list = s.prs[repo] = s.prs[repo] || [];
  const n = s.next || 1; s.next = n + 1;
  list.push({ number: n, state: 'OPEN', mergedAt: null, url: 'https://github.com/' + repo + '/pull/' + n,
    headRefName: get('--head'), headRepositoryOwner: { login: repo.split('/')[0] },
    title: get('--title'), base: get('--base'), draft: a.includes('--draft'),
    body: fs.readFileSync(get('--body-file'), 'utf8') });
  save();
  process.stdout.write('https://github.com/' + repo + '/pull/' + n + '\\n');
  process.exit(0);
}
process.stderr.write('fake gh: unsupported ' + a.join(' ') + '\\n');
process.exit(2);
`;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 180000, ...opts });
  assert.ifError(r.error);
  return r;
}
function git(cwd, args, env) {
  const r = run('git', args, { cwd, env });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-fleet-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fx = {
    dir,
    home: path.join(dir, 'home'),
    cache: path.join(dir, 'cache'),
    tmp: path.join(dir, 'tmp'),
    bin: path.join(dir, 'bin'),
    base: path.join(dir, 'remotes'),
    ghState: path.join(dir, 'gh-state.json'),
    ghLog: path.join(dir, 'gh-log.jsonl'),
    latest: path.join(dir, 'latest.json'),
    registry: path.join(dir, 'moskills-fleet.json'),
    gitconfig: path.join(dir, 'gitconfig'),
  };
  for (const d of [fx.home, fx.cache, fx.tmp, fx.bin, fx.base]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(fx.bin, 'gh'), FAKE_GH, { mode: 0o755 });
  fs.writeFileSync(fx.ghState, JSON.stringify({ prs: {} }));
  fs.writeFileSync(fx.ghLog, '');
  fs.writeFileSync(fx.latest, JSON.stringify({ name: 'moskills', version: VERSION }));
  fs.writeFileSync(fx.gitconfig, '[user]\n\temail = runner@example.invalid\n\tname = fleet runner\n[init]\n\tdefaultBranch = main\n');
  fx.env = {
    ...process.env,
    HOME: fx.home,
    TMPDIR: fx.tmp,
    PATH: fx.bin + path.delimiter + process.env.PATH,
    MOSKILLS_CACHE_DIR: fx.cache,
    MOSKILLS_FLEET_GIT_BASE: fx.base,
    MOSKILLS_FLEET_LATEST_URL: fx.latest,
    FAKE_GH_STATE: fx.ghState,
    FAKE_GH_LOG: fx.ghLog,
    GIT_CONFIG_GLOBAL: fx.gitconfig,
    GIT_CONFIG_NOSYSTEM: '1',
    MOSKILLS_NO_UPDATE_CHECK: '1',
    MOSKILLS_NO_TRACE: '1',
  };
  delete fx.env.MOSKILLS_FLEET_LOCKED;
  return fx;
}

// A project on a bare remote, installed by this moskills, with an older record version.
function remote(fx, repo, opts = {}) {
  const [owner, name] = repo.split('/');
  const src = path.join(fx.dir, 'src', owner, name);
  fs.mkdirSync(src, { recursive: true });
  git(src, ['init', '-q', '-b', 'main'], fx.env);
  fs.writeFileSync(path.join(src, 'README.md'), `# ${name}\n`);
  const init = run('sh', [path.join(ROOT, 'moskills'), 'init', ...(opts.hooks ? [] : ['--no-hooks']), '--target', src], { env: fx.env });
  assert.equal(init.status, 0, init.stderr + init.stdout);
  const mf = path.join(src, '.moskills.json');
  fs.writeFileSync(mf, fs.readFileSync(mf, 'utf8').replace(/"version": *"[^"]*"/, `"version": "${opts.version || OLD}"`));
  if (opts.prepare) opts.prepare(src);
  git(src, ['add', '-A'], fx.env);
  git(src, ['commit', '-q', '--no-verify', '-m', 'install moskills'], fx.env);
  const bare = path.join(fx.base, owner, `${name}.git`);
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  git(fx.dir, ['init', '-q', '--bare', '-b', 'main', bare], fx.env);
  git(src, ['push', '-q', bare, 'main'], fx.env);
  return { src, bare };
}

function registry(fx, projects) {
  fs.writeFileSync(fx.registry, JSON.stringify({ version: 1, projects }, null, 2));
}
function fleet(fx, args = [], env = {}) {
  return run(process.execPath, [FLEET, ...args], { env: { ...fx.env, ...env } });
}
function sync(fx, extra = [], env = {}) {
  return fleet(fx, ['sync', '--registry', fx.registry, ...extra], env);
}
function ghCalls(fx) {
  return fs.readFileSync(fx.ghLog, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
}
function creates(fx) { return ghCalls(fx).filter(a => a[0] === 'pr' && a[1] === 'create'); }
function ghPrs(fx, repo) { return JSON.parse(fs.readFileSync(fx.ghState, 'utf8')).prs[repo] || []; }
function setPrs(fx, repo, prs) {
  const s = JSON.parse(fs.readFileSync(fx.ghState, 'utf8'));
  s.prs[repo] = prs;
  fs.writeFileSync(fx.ghState, JSON.stringify(s));
}
function remoteRef(fx, bare, branch = BRANCH) {
  const r = run('git', ['--git-dir', bare, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { env: fx.env });
  return r.status === 0 ? r.stdout.trim() : null;
}
function snapshot(dir, skip = []) {
  const h = crypto.createHash('sha256');
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (skip.some(s => p === s || p.startsWith(s + path.sep))) continue;
      h.update(p);
      if (e.isSymbolicLink()) h.update('->' + fs.readlinkSync(p));
      else if (e.isDirectory()) walk(p);
      else h.update(fs.readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex');
}
function workClone(fx, repo) { return path.join(fx.cache, 'fleet', 'github.com', ...repo.split('/')); }
function pr(number, state, extra = {}) {
  return { number, state, mergedAt: state === 'MERGED' ? '2026-12-20T00:00:00Z' : null,
    url: `https://github.com/Mouad1/demo/pull/${number}`, headRefName: BRANCH,
    headRepositoryOwner: { login: 'Mouad1' }, ...extra };
}

test('older project gets one pull request', t => { // MSK-045
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`Mouad1/demo\\s+pull request #1: v${OLD} -> v${VERSION}`));
  assert.ok(remoteRef(fx, bare), 'sync branch pushed');
  const c = creates(fx);
  assert.equal(c.length, 1);
  const a = c[0];
  assert.equal(a[a.indexOf('-R') + 1], 'Mouad1/demo');
  assert.equal(a[a.indexOf('--base') + 1], 'main');
  assert.equal(a[a.indexOf('--head') + 1], BRANCH);
  assert.equal(a[a.indexOf('--title') + 1], `chore: sync moskills standard v${OLD} -> v${VERSION}`);
  assert.ok(!a.includes('--draft'));
  const msg = git(fx.dir, ['--git-dir', bare, 'log', '-1', '--format=%B', `refs/heads/${BRANCH}`], fx.env);
  assert.match(msg, new RegExp(`^chore: sync moskills standard v${OLD} -> v${VERSION}`));
  assert.match(msg, new RegExp(`Moskills-Fleet: v${VERSION}`));
  const synced = git(fx.dir, ['--git-dir', bare, 'show', `refs/heads/${BRANCH}:.moskills.json`], fx.env);
  assert.match(synced, new RegExp(`"version": "${VERSION}"`));
  const body = ghPrs(fx, 'Mouad1/demo')[0].body;
  assert.match(body, /Merge is your decision/);
  assert.doesNotMatch(body, new RegExp(fx.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('open pull request', t => { // MSK-046
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  setPrs(fx, 'Mouad1/demo', [pr(7, 'OPEN')]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /pull request open #7/);
  assert.equal(remoteRef(fx, bare), null);
  assert.equal(creates(fx).length, 0);
});

test('declined pull request', t => { // MSK-047
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  setPrs(fx, 'Mouad1/demo', [pr(7, 'CLOSED')]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`declined v${VERSION} \\(#7\\)`));
  assert.equal(remoteRef(fx, bare), null);
  assert.equal(creates(fx).length, 0);
});

test('merged pull request and fork pull request', t => {
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  setPrs(fx, 'Mouad1/demo', [pr(8, 'MERGED')]);
  assert.match(sync(fx).stdout, new RegExp(`merged #8, base still v${OLD}`));
  setPrs(fx, 'Mouad1/demo', [pr(9, 'OPEN', { headRepositoryOwner: { login: 'someone' } })]);
  const r = sync(fx);
  assert.match(r.stdout, /pull request #\d+: v/, 'a pull request from a fork does not count');
});

test('no write outside the cache', t => { // MSK-048
  const fx = fixture(t);
  const { src } = remote(fx, 'Mouad1/demo');
  fs.appendFileSync(path.join(src, 'README.md'), 'work in progress\n');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const beforeHome = snapshot(fx.home);
  const beforeSrc = snapshot(src);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(creates(fx).length, 1);
  assert.equal(snapshot(fx.home), beforeHome);
  assert.equal(snapshot(src), beforeSrc);
});

test('gh allowed list', t => { // MSK-049
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo', { prepare: src => fs.appendFileSync(path.join(src, '.claude/standard/base.md'), '\nLocal rule.\n') });
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const s = JSON.parse(fs.readFileSync(fx.ghState, 'utf8'));
  s.refuseDraft = true;
  fs.writeFileSync(fx.ghState, JSON.stringify(s));
  assert.equal(sync(fx).status, 0);
  const allowed = new Set(['auth status', 'auth git-credential', 'pr list', 'pr create']);
  for (const a of ghCalls(fx)) assert.ok(allowed.has(`${a[0]} ${a[1]}`), a.join(' '));
});

test('kept file gives needs decision', t => { // MSK-050
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo', {
    prepare: src => {
      fs.appendFileSync(path.join(src, '.claude/standard/base.md'), '\nLocal rule of this project.\n');
      const old = path.join(src, '.claude/skills/oldskill/SKILL.md');
      fs.mkdirSync(path.dirname(old), { recursive: true });
      fs.writeFileSync(old, 'old\n');
      const sum = crypto.createHash('sha256').update('old\n').digest('hex');
      fs.appendFileSync(path.join(src, '.claude/standard/.manifest.sum'), `${sum}  .claude/skills/oldskill/SKILL.md\n`);
      fs.writeFileSync(old, 'my change\n');
    },
  });
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /needs decision \(2 kept files\)/);
  const [a] = creates(fx);
  assert.match(a[a.indexOf('--title') + 1], /^\[needs decision\] chore: sync moskills standard/);
  assert.ok(a.includes('--draft'));
  const body = ghPrs(fx, 'Mouad1/demo')[0].body;
  assert.equal((body.match(/^diff --git/gm) || []).length, 1, body);
  assert.match(body, /\.claude\/standard\/base\.md/);
  assert.match(body, /Local rule of this project/);
  assert.match(body, /\.claude\/skills\/oldskill\/SKILL\.md/);
  assert.match(body, /ships no template/);
});

test('draft refused', t => { // MSK-051
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo', { prepare: src => fs.appendFileSync(path.join(src, '.claude/standard/base.md'), '\nLocal rule.\n') });
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const s = JSON.parse(fs.readFileSync(fx.ghState, 'utf8'));
  s.refuseDraft = true;
  fs.writeFileSync(fx.ghState, JSON.stringify(s));
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const c = creates(fx);
  assert.equal(c.length, 2);
  assert.ok(c[0].includes('--draft'));
  assert.ok(!c[1].includes('--draft'));
  assert.match(c[1][c[1].indexOf('--title') + 1], /^\[needs decision\] /);
  assert.match(r.stdout, /pull request #1: v.*needs decision/);
});

test('sync off', t => { // MSK-052
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo', sync: false }]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`behind: v${OLD} -> v${VERSION} \\(sync off\\)`));
  assert.equal(remoteRef(fx, bare), null);
  assert.equal(creates(fx).length, 0);
});

test('path entry', t => { // MSK-053
  const fx = fixture(t);
  const { src } = remote(fx, 'Mouad1/demo');
  fs.appendFileSync(path.join(src, 'README.md'), 'work in progress\n');
  registry(fx, [{ path: src }, { path: path.join(fx.dir, 'not-here') }]);
  const before = snapshot(src);
  const r = sync(fx, [], { PATH: process.env.PATH });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`report only: v${OLD} \\(no remote\\)`));
  assert.match(r.stdout, /skip: not on this runner/);
  assert.equal(snapshot(src), before);
});

test('install not the latest', t => { // MSK-054
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  for (const v of ['0.0.1', '99.0.0']) {
    fs.writeFileSync(fx.latest, JSON.stringify({ version: v }));
    const r = sync(fx);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, new RegExp(`install v${VERSION} is not the latest v${v.replace(/\./g, '\\.')}`));
  }
  assert.equal(remoteRef(fx, bare), null);
  assert.equal(ghCalls(fx).length, 0);
});

test('latest unreadable', t => { // MSK-055
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  assert.equal(sync(fx, [], { MOSKILLS_FLEET_LATEST_URL: path.join(fx.dir, 'missing.json') }).status, 1);
  fs.writeFileSync(fx.latest, '{"version": "not a version"}');
  assert.equal(sync(fx).status, 1);
  assert.equal(remoteRef(fx, bare), null);
});

test('one error, others continue', t => { // MSK-056
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/missing' }, { repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /Mouad1\/missing\s+error: /);
  assert.match(r.stdout, /Mouad1\/demo\s+pull request #1/);
  assert.ok(remoteRef(fx, bare));
});

test('bad entries are reported and the next entry runs', t => {
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: '../evil' }, { repo: 'a/b', path: '/x' }, { repo: 'Mouad1/demo', base: 'bad..name' },
    { repo: 'Mouad1/demo', sync: 'no' }, { repo: 'Mouad1/demo' }, { repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 1, r.stdout);
  assert.equal((r.stdout.match(/error: /g) || []).length, 5, r.stdout);
  assert.match(r.stdout, /Mouad1\/demo\s+pull request #1/);
});

test('killed run leaves no block', t => { // MSK-057
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  assert.equal(sync(fx, ['--dry-run']).status, 0);
  const wc = workClone(fx, 'Mouad1/demo');
  const left = path.join(fx.tmp, 'left-by-a-killed-run');
  git(wc, ['worktree', 'add', '-q', '--detach', left, 'refs/remotes/origin/main'], fx.env);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(remoteRef(fx, bare));
  assert.equal(git(wc, ['worktree', 'list'], fx.env).split('\n').length, 1);
  assert.ok(!fs.existsSync(left));
});

const hasFlock = run('sh', ['-c', 'command -v flock']).status === 0;

test('live lock', { skip: !hasFlock && 'no flock' }, async t => { // MSK-058
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  fs.mkdirSync(path.join(fx.cache, 'fleet'), { recursive: true });
  const holder = spawn('flock', [path.join(fx.cache, 'fleet', '.lock'), 'sleep', '30'], { stdio: 'ignore' });
  t.after(() => holder.kill('SIGKILL'));
  await new Promise(r => setTimeout(r, 300));
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /another fleet sync is running/);
  assert.equal(remoteRef(fx, bare), null);
});

test('stale lock', { skip: !hasFlock && 'no flock' }, async t => { // MSK-059
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  fs.mkdirSync(path.join(fx.cache, 'fleet'), { recursive: true });
  const holder = spawn('flock', [path.join(fx.cache, 'fleet', '.lock'), 'sleep', '30'], { stdio: 'ignore', detached: true });
  await new Promise(r => setTimeout(r, 300));
  process.kill(-holder.pid, 'SIGKILL'); // the run and its children die, as after a crash
  await new Promise(r => holder.on('exit', r));
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(remoteRef(fx, bare));
});

test('dry run', t => { // MSK-060
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const r = sync(fx, ['--dry-run']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, new RegExp(`would open a pull request: v${OLD} -> v${VERSION}`));
  assert.equal(remoteRef(fx, bare), null);
  assert.equal(creates(fx).length, 0);
  // Every object of the work clone, reachable or not, comes from the remote: no commit was made.
  const objects = args => git(fx.dir, [...args, 'cat-file', '--batch-all-objects', '--batch-check=%(objectname)'], fx.env).split('\n').sort();
  assert.deepEqual(objects(['-C', workClone(fx, 'Mouad1/demo')]), objects(['--git-dir', bare]));
});

test('no gh', t => { // MSK-061
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const noGh = path.join(fx.dir, 'nogh');
  fs.mkdirSync(noGh);
  for (const tool of ['git', 'flock', 'sh']) {
    const w = run('sh', ['-c', `command -v ${tool}`]).stdout.trim();
    if (w) fs.symlinkSync(w, path.join(noGh, tool));
  }
  const r = sync(fx, [], { PATH: noGh });
  assert.equal(r.status, 1, r.stdout);
  assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
  assert.match(r.stderr, /gh/);
  assert.ok(!fs.existsSync(path.join(fx.cache, 'fleet', 'github.com')));
  const s = JSON.parse(fs.readFileSync(fx.ghState, 'utf8'));
  s.authOk = false;
  fs.writeFileSync(fx.ghState, JSON.stringify(s));
  const r2 = sync(fx);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /gh auth login/);
});

test('create-only push', t => { // MSK-062
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  const { pushCreateOnly } = require(FLEET);
  const wt = path.join(fx.dir, 'wt');
  git(fx.dir, ['clone', '-q', bare, wt], fx.env);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'first\n');
  git(wt, ['add', '-A'], fx.env);
  git(wt, ['commit', '-q', '-m', 'first'], fx.env);
  assert.equal(pushCreateOnly(wt, BRANCH, { env: fx.env }).result, 'created');
  const first = remoteRef(fx, bare);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'second\n');
  git(wt, ['commit', '-q', '-am', 'second'], fx.env);
  assert.equal(pushCreateOnly(wt, BRANCH, { env: fx.env }).result, 'exists');
  assert.equal(remoteRef(fx, bare), first);
});

test('branch without pull request', t => {
  const fx = fixture(t);
  const { bare, src } = remote(fx, 'Mouad1/demo');
  git(src, ['push', '-q', bare, `main:refs/heads/${BRANCH}`], fx.env);
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`branch without pull request: delete ${BRANCH.replace(/\./g, '\\.')} to retry`));
  assert.equal(creates(fx).length, 0);
});

test('unsafe path', t => { // MSK-063
  const fx = fixture(t);
  const sentinel = path.join(fx.dir, 'sentinel.txt');
  fs.writeFileSync(sentinel, 'keep me\n');
  const a = remote(fx, 'Mouad1/linked', {
    prepare: src => { fs.rmSync(path.join(src, '.gitignore'), { force: true }); fs.symlinkSync(sentinel, path.join(src, '.gitignore')); },
  });
  const b = remote(fx, 'Mouad1/escape', {
    prepare: src => fs.appendFileSync(path.join(src, '.claude/standard/.manifest.sum'),
      `${crypto.createHash('sha256').update('keep me\n').digest('hex')}  ../sentinel.txt\n`),
  });
  const c = remote(fx, 'Mouad1/shorthash', {
    prepare: src => fs.appendFileSync(path.join(src, '.claude/standard/.manifest.sum'), 'ab  .claude/commands/../../../sentinel.txt\n'),
  });
  registry(fx, [{ repo: 'Mouad1/linked' }, { repo: 'Mouad1/escape' }, { repo: 'Mouad1/shorthash' }]);
  const r = sync(fx);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /Mouad1\/linked\s+error: unsafe path: \.gitignore/);
  assert.match(r.stdout, /Mouad1\/escape\s+error: unsafe path: \.\.\/sentinel\.txt/);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep me\n');
  assert.equal(remoteRef(fx, a.bare), null);
  assert.equal(remoteRef(fx, b.bare), null);
  assert.match(r.stdout, /Mouad1\/shorthash\s+error: unsafe path: \.claude\/commands\/\.\.\/\.\.\/\.\.\/sentinel\.txt/);
  assert.equal(remoteRef(fx, c.bare), null);
});

test('record not updated', t => { // MSK-064
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const wrapper = path.join(fx.dir, 'moskills-wrapper');
  fs.writeFileSync(wrapper, `#!/bin/sh
sh "${path.join(ROOT, 'moskills')}" "$@" || exit $?
if [ "$1" = sync ]; then
  t=$3
  sed 's/"version": *"[^"]*"/"version": "${OLD}"/' "$t/.moskills.json" > "$t/.moskills.json.x" && mv "$t/.moskills.json.x" "$t/.moskills.json"
fi
`, { mode: 0o755 });
  const r = sync(fx, [], { MOSKILLS_FLEET_MOSKILLS: wrapper });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /error: sync did not update \.moskills\.json/);
  assert.equal(remoteRef(fx, bare), null);
});

test('secret in a kept file stays out of the body', t => {
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo', {
    prepare: src => fs.appendFileSync(path.join(src, '.claude/standard/base.md'), '\nkey AKIA' + 'ABCDEFGHIJKLMNOP\n'),
  });
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  // The kept file is not in the commit, so only the body scan can catch it.
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const body = ghPrs(fx, 'Mouad1/demo')[0].body;
  assert.doesNotMatch(body, /AKIA/);
});

test('schedule writes the timer', t => { // MSK-065
  const fx = fixture(t);
  const unitDir = path.join(fx.dir, 'systemd');
  const r = fleet(fx, ['schedule', '--registry', 'https://github.com/Mouad1/fleet.git'],
    { MOSKILLS_SYSTEMD_DIR: unitDir, MOSKILLS_NO_SYSTEMCTL: '1' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const timer = fs.readFileSync(path.join(unitDir, 'moskills-fleet.timer'), 'utf8');
  const service = fs.readFileSync(path.join(unitDir, 'moskills-fleet.service'), 'utf8');
  assert.match(timer, /^OnCalendar=\*-\*-\* 07:30$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(service, /npx -y --prefer-online moskills@latest fleet sync --registry https:\/\/github\.com\/Mouad1\/fleet\.git/);
  assert.match(service, /last-run\.log/);
  assert.match(r.stdout, /loginctl enable-linger/);
  assert.match(r.stdout, /gh auth login --with-token/);
  const bad = fleet(fx, ['schedule', '--registry', 'https://me:tok@github.com/Mouad1/fleet.git'],
    { MOSKILLS_SYSTEMD_DIR: unitDir, MOSKILLS_NO_SYSTEMCTL: '1' });
  assert.equal(bad.status, 1);
});

test('both entry points reach fleet', t => {
  const fx = fixture(t);
  const sh = run('sh', [path.join(ROOT, 'moskills'), 'fleet', '--help'], { env: fx.env });
  assert.equal(sh.status, 0, sh.stderr);
  assert.match(sh.stdout, /fleet sync --registry/);
  const npm = run(process.execPath, [path.join(ROOT, 'bin', 'moskills.cjs'), 'fleet', '--help'], { env: fx.env });
  assert.equal(npm.status, 0, npm.stderr);
  assert.match(npm.stdout, /fleet sync --registry/);
  assert.match(run('sh', [path.join(ROOT, 'moskills'), '--help'], { env: fx.env }).stdout, /fleet sync --registry/);
  assert.match(run(process.execPath, [path.join(ROOT, 'bin', 'moskills.cjs'), '--help'], { env: fx.env }).stdout, /moskills fleet/);
});

test('registry from a git URL', t => {
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  const reg = path.join(fx.dir, 'fleet-src');
  fs.mkdirSync(reg);
  git(reg, ['init', '-q', '-b', 'main'], fx.env);
  fs.writeFileSync(path.join(reg, 'moskills-fleet.json'), JSON.stringify({ version: 1, projects: [{ repo: 'Mouad1/demo' }] }));
  git(reg, ['add', '-A'], fx.env);
  git(reg, ['commit', '-q', '-m', 'registry'], fx.env);
  const regBare = path.join(fx.dir, 'fleet.git');
  git(fx.dir, ['clone', '-q', '--bare', reg, regBare], fx.env);
  const r = fleet(fx, ['sync', '--registry', `file://${regBare}`]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(remoteRef(fx, bare));
  assert.equal(fleet(fx, ['sync', '--registry', 'https://me:secret@github.com/Mouad1/fleet.git']).status, 1);
});

// ---------- council round 3 ----------

test('manifest line through a link', t => { // MSK-063
  const fx = fixture(t);
  const outside = path.join(fx.dir, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'victim.txt'), 'keep me\n');
  const sha = crypto.createHash('sha256').update('keep me\n').digest('hex');
  const { bare } = remote(fx, 'Mouad1/demo', {
    prepare: src => {
      fs.mkdirSync(path.join(src, 'data'));
      fs.symlinkSync(outside, path.join(src, 'data', 'link'));
      fs.appendFileSync(path.join(src, '.claude/standard/.manifest.sum'), `${sha}  data/link/victim.txt\n`);
    },
  });
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /error: unsafe path: data\/link\/victim\.txt/);
  assert.ok(fs.existsSync(path.join(outside, 'victim.txt')));
  assert.equal(remoteRef(fx, bare), null);
});

test('schedule runs no shell', t => { // MSK-065
  const fx = fixture(t);
  const unitDir = path.join(fx.dir, 'systemd');
  const env = { MOSKILLS_SYSTEMD_DIR: unitDir, MOSKILLS_NO_SYSTEMCTL: '1' };
  for (const url of ['https://github.com/o/f.git?a=1&b=2', 'https://github.com/o/$(id).git', 'https://github.com/o/f.git;id']) {
    const r = fleet(fx, ['schedule', '--registry', url], env);
    assert.equal(r.status, 1, url);
    assert.ok(!fs.existsSync(path.join(unitDir, 'moskills-fleet.service')), url);
  }
  const r = fleet(fx, ['schedule', '--registry', 'git@github.com:Mouad1/fleet.git'], env);
  assert.equal(r.status, 0, r.stderr);
  const exec = fs.readFileSync(path.join(unitDir, 'moskills-fleet.service'), 'utf8').match(/^ExecStart=(.*)$/m)[1];
  assert.match(exec, /^\/\S+\/npx -y --prefer-online moskills@latest fleet sync --registry git@github\.com:Mouad1\/fleet\.git$/);
});

test('an option without its value is refused', t => {
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  for (const extra of [['--only'], ['--only', ''], ['--only', '--dry-run']]) {
    const r = sync(fx, extra);
    assert.equal(r.status, 1, JSON.stringify(extra));
    assert.match(r.stderr, /--only needs a value/);
  }
  assert.equal(fleet(fx, ['sync', '--registry']).status, 1);
  assert.equal(remoteRef(fx, bare), null);
  assert.equal(creates(fx).length, 0);
});

test('a link in the cache is refused', t => { // MSK-048
  const fx = fixture(t);
  remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const elsewhere = path.join(fx.dir, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.mkdirSync(path.join(fx.cache, 'fleet', 'github.com'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(fx.cache, 'fleet', 'github.com', 'Mouad1'));
  const r = sync(fx, ['--dry-run']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /error: unsafe cache path/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('runner hooksPath does not switch the guard off', t => {
  const fx = fixture(t);
  const runnerHooks = path.join(fx.dir, 'runner-hooks');
  fs.mkdirSync(runnerHooks);
  const { bare } = remote(fx, 'Mouad1/demo', { hooks: true });
  fs.appendFileSync(fx.gitconfig, `[core]\n\thooksPath = ${runnerHooks}\n`);
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(remoteRef(fx, bare));
  const hook = path.join(workClone(fx, 'Mouad1/demo'), '.git', 'hooks', 'pre-commit');
  assert.match(fs.readFileSync(hook, 'utf8'), /# moskills:hook/);
  assert.deepEqual(fs.readdirSync(runnerHooks), []);
});

test('a hook that refuses stops the push', t => {
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  // sync writes the refusing hook where commit looks for it: the hooks folder of the work clone.
  const wrapper = path.join(fx.dir, 'moskills-wrapper');
  fs.writeFileSync(wrapper, `#!/bin/sh
sh "${path.join(ROOT, 'moskills')}" "$@" || exit $?
d=$(git config core.hooksPath)
mkdir -p "$d" && printf '#!/bin/sh\\necho guard says no >&2\\nexit 1\\n' > "$d/pre-commit" && chmod +x "$d/pre-commit"
`, { mode: 0o755 });
  const r = sync(fx, [], { MOSKILLS_FLEET_MOSKILLS: wrapper });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /error: commit refused: guard says no/);
  assert.equal(remoteRef(fx, bare), null);
});

test('a record that cannot be read is an error', t => {
  const fx = fixture(t);
  remote(fx, 'Mouad1/broken', { prepare: src => fs.writeFileSync(path.join(src, '.moskills.json'), '{ not json') });
  remote(fx, 'Mouad1/noversion', { prepare: src => fs.writeFileSync(path.join(src, '.moskills.json'), '{}\n') });
  registry(fx, [{ repo: 'Mouad1/broken' }, { repo: 'Mouad1/noversion' }]);
  const r = sync(fx, ['--dry-run']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /Mouad1\/broken\s+error: \.moskills\.json is not valid JSON/);
  assert.match(r.stdout, /Mouad1\/noversion\s+error: \.moskills\.json has no valid version/);
});

// A PATH with the tools of the runner but no flock, as on macOS.
function noFlockPath(fx) {
  const noFlock = path.join(fx.dir, 'noflock');
  fs.mkdirSync(noFlock);
  for (const tool of ['git', 'sh', 'sed', 'awk', 'grep', 'mkdir', 'cat', 'cp', 'rm', 'rmdir', 'chmod', 'mv', 'dirname',
    'basename', 'tr', 'sort', 'uniq', 'head', 'tail', 'cut', 'wc', 'find', 'date', 'env', 'printf', 'sha256sum', 'shasum',
    'mktemp', 'ln', 'ls', 'touch', 'od', 'readlink', 'realpath', 'diff', 'cmp', 'node', 'uname', 'id', 'xargs', 'tee', 'sleep']) {
    const w = run('sh', ['-c', `command -v ${tool}`]).stdout.trim();
    if (w && w.startsWith('/')) fs.symlinkSync(w, path.join(noFlock, tool));
  }
  fs.copyFileSync(path.join(fx.bin, 'gh'), path.join(noFlock, 'gh'));
  fs.chmodSync(path.join(noFlock, 'gh'), 0o755);
  return noFlock;
}

test('lock folder without an owner', t => { // MSK-058
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const noFlock = noFlockPath(fx);
  const lockDir = path.join(fx.cache, 'fleet', '.lock.d');
  fs.mkdirSync(lockDir, { recursive: true });
  const r = sync(fx, [], { PATH: noFlock });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /lock without a valid owner/);
  assert.equal(remoteRef(fx, bare), null);
  fs.rmdirSync(lockDir);
  const ok = sync(fx, [], { PATH: noFlock });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(remoteRef(fx, bare));
  assert.ok(!fs.existsSync(lockDir));
});

test('time limit stops the helpers of sync', t => {
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const pidFile = path.join(fx.dir, 'helper.pid');
  const slow = path.join(fx.dir, 'slow-moskills');
  fs.writeFileSync(slow, `#!/bin/sh\nsleep 300 &\necho $! > "${pidFile}"\nwait\n`, { mode: 0o755 });
  const r = sync(fx, [], { MOSKILLS_FLEET_MOSKILLS: slow, MOSKILLS_FLEET_SYNC_MS: '1500' });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /error: time limit \(moskills sync\)/);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  assert.equal(remoteRef(fx, bare), null);
});

for (const withFlock of [true, false]) {
  const name = `a run killed during sync blocks the next run nowhere (${withFlock ? 'flock' : 'lock folder'})`;
  test(name, { skip: withFlock && !hasFlock && 'no flock' }, async t => { // MSK-057
    const fx = fixture(t);
    const { bare } = remote(fx, 'Mouad1/demo');
    registry(fx, [{ repo: 'Mouad1/demo' }]);
    const extra = withFlock ? {} : { PATH: noFlockPath(fx) };
    const marker = path.join(fx.dir, 'in-sync.pid');
    const slow = path.join(fx.dir, 'slow-moskills');
    fs.writeFileSync(slow, `#!/bin/sh\necho $$ > "${marker}"\nexec sleep 300\n`, { mode: 0o755 });
    const child = spawn(process.execPath, [FLEET, 'sync', '--registry', fx.registry],
      { env: { ...fx.env, ...extra, MOSKILLS_FLEET_MOSKILLS: slow }, stdio: 'ignore', detached: true });
    for (let i = 0; i < 300 && !fs.existsSync(marker); i++) await new Promise(r => setTimeout(r, 100));
    assert.ok(fs.existsSync(marker), 'the run reached sync');
    // As systemd stops a unit: every process of the run dies.
    const helper = Number(fs.readFileSync(marker, 'utf8'));
    for (const g of [child.pid, helper]) { try { process.kill(-g, 'SIGKILL'); } catch {} }
    await new Promise(r => (child.exitCode !== null || child.signalCode) ? r() : child.on('exit', r));
    const wc = workClone(fx, 'Mouad1/demo');
    assert.equal(git(wc, ['worktree', 'list'], fx.env).split('\n').length, 2, 'the killed run left its worktree');
    let r = sync(fx, [], extra);
    if (!withFlock) {
      // The lock folder is never taken over (MSK-058): the run names it, a person removes it.
      assert.equal(r.status, 1, r.stderr + r.stdout);
      const m = /stale lock: remove (\S+)/.exec(r.stderr);
      assert.ok(m, r.stderr);
      fs.rmSync(m[1], { recursive: true, force: true });
      r = sync(fx, [], extra);
    }
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(remoteRef(fx, bare));
    assert.equal(git(wc, ['worktree', 'list'], fx.env).split('\n').length, 1);
  });
}

test('registry checks survive a NUL', () => {
  const { checkEntries } = require(FLEET);
  const out = checkEntries([{ repo: 'a/b', base: 'x\u0000y' }, { path: '/x\u0000y' }, { repo: 'c/d' }], process.env);
  assert.match(out[0].error, /"base" is not a branch name/);
  assert.match(out[1].error, /"path" is not an absolute path/);
  assert.equal(out[2].error, undefined);
});

test('a long body keeps its end', () => {
  const { buildBody } = require(FLEET);
  const kept = new Map();
  for (let i = 0; i < 900; i++) kept.set(`.claude/skills/${'x'.repeat(120)}-${i}/SKILL.md`, 'retired');
  const olderPulls = Array.from({ length: 25 }, (_, i) => 1000 + i);
  const body = buildBody({ from: '0.1.0', to: VERSION, kept, doctor: 'ok', olderPulls, worktree: '/nowhere', env: process.env });
  assert.ok(body.length <= 60000, String(body.length));
  assert.match(body, /#1024\. This job does not close it\.\n\nOpened by moskills fleet sync\. Merge is your decision\.$/);
  const few = new Map([...kept].slice(0, 300));
  const body2 = buildBody({ from: '0.1.0', to: VERSION, kept: few, doctor: 'ok', olderPulls, worktree: '/nowhere', env: process.env });
  assert.ok(body2.length <= 60000);
  for (const name of few.keys()) assert.ok(body2.includes(name), name);
});

test('another runner opened the pull request first', t => {
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  registry(fx, [{ repo: 'Mouad1/demo' }]);
  const st = JSON.parse(fs.readFileSync(fx.ghState, 'utf8'));
  st.alreadyExists = true;
  fs.writeFileSync(fx.ghState, JSON.stringify(st));
  const r = sync(fx);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Mouad1\/demo\s+pull request open #7/);
  assert.ok(remoteRef(fx, bare));
});

test('push of the same commit is reported as same', t => {
  const fx = fixture(t);
  const { bare } = remote(fx, 'Mouad1/demo');
  const { pushCreateOnly } = require(FLEET);
  const wt = path.join(fx.dir, 'wt');
  git(fx.dir, ['clone', '-q', bare, wt], fx.env);
  fs.writeFileSync(path.join(wt, 'a.txt'), 'first\n');
  git(wt, ['add', '-A'], fx.env);
  git(wt, ['commit', '-q', '-m', 'first'], fx.env);
  assert.equal(pushCreateOnly(wt, BRANCH, { env: fx.env }).result, 'created');
  assert.equal(pushCreateOnly(wt, BRANCH, { env: fx.env }).result, 'same');
});
