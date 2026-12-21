'use strict';
// moskills fleet: open one pull request per project whose committed standard is
// older than the npm `latest` moskills (spec docs/specs/2026-12-20-fleet-sync-prs.md).
// It works in its own cache clones: it never writes to a folder that a person
// uses, and it never merges. No dependencies: git, gh and this install only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { scanText } = require('./secret-scan.cjs');

const ROOT = path.join(__dirname, '..');
const INSTALL = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const NET_MS = 120000;
const SYNC_MS = Number(process.env.MOSKILLS_FLEET_SYNC_MS) || 600000; // tests set a short limit
const BODY_MAX = 60000;
const DIFF_MAX = 8000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const LOCK_BUSY = 75;

const USAGE = `moskills fleet: one pull request per project that is behind

  fleet sync --registry <file|git URL> [--dry-run] [--only owner/name]
      For each project of moskills-fleet.json whose .moskills.json on the base
      branch is older than the npm latest moskills, run moskills sync in a cache
      clone and open a pull request. Never merges; never touches your clones.
  fleet schedule --registry <git URL>
      Write a systemd user timer: daily at 07:30, npx -y --prefer-online
      moskills@latest fleet sync --registry <git URL>.

Needs git, gh (logged in, fine-grained token) and Node.js 18+.
Spec: docs/specs/2026-12-20-fleet-sync-prs.md`;

// ---------- small helpers ----------
function versionLt(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) < (y[i] || 0)) return true;
    if ((x[i] || 0) > (y[i] || 0)) return false;
  }
  return false;
}
const isVersion = v => typeof v === 'string' && /^\d+(\.\d+)*$/.test(v);
const firstLine = s => String(s || '').split('\n').map(l => l.trim()).find(Boolean) || 'failed';
const syncBranch = v => `chore/moskills-sync-v${v}`;

function cacheDir(env) {
  return env.MOSKILLS_CACHE_DIR || path.join(env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'moskills');
}

function childEnv(env) {
  return { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GH_PROMPT_DISABLED: '1',
    MOSKILLS_NO_AUTOSYNC: '1', GIT_LFS_SKIP_SMUDGE: '1', MOSKILLS_NO_TRACE: '1' };
}

// group: the child gets its own process group, and the whole group is stopped when the
// call returns, so a helper that the child started does not outlive the time limit.
function exec(cmd, args, { cwd, env = process.env, timeout = NET_MS, input, group = false } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: childEnv(env), encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    input, maxBuffer: 64 * 1024 * 1024, detached: group });
  if (group && r.pid) { try { process.kill(-r.pid, 'SIGKILL'); } catch {} }
  const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT') || r.signal === 'SIGKILL';
  return { status: r.error ? 127 : r.status, stdout: r.stdout || '', stderr: r.stderr || '', timedOut, error: r.error };
}
const failure = r => r.timedOut ? 'time limit' : firstLine(r.stderr || r.stdout);

// git with no hook, and credentials from gh for each call (the runner's git config stays as it is).
function git(args, { cwd, env, timeout, hooks = '/dev/null', input } = {}) {
  const pre = ['-c', `core.hooksPath=${hooks}`, '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];
  return exec('git', [...pre, ...args], { cwd, env, timeout, input });
}
function gitOk(args, opts) {
  const r = git(args, opts);
  if (r.timedOut || r.status !== 0) throw new Error(failure(r));
  return r.stdout.trim();
}

function onPath(cmd, env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}

// ---------- the target version ----------
async function readLatest(env) {
  const src = env.MOSKILLS_FLEET_LATEST_URL ||
    `${String(env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '')}/moskills/latest`;
  let text;
  if (/^https?:\/\//.test(src)) {
    const res = await fetch(src, { signal: AbortSignal.timeout(30000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`${src}: HTTP ${res.status}`);
    text = await res.text();
  } else {
    text = fs.readFileSync(src, 'utf8');
  }
  let v;
  try { v = JSON.parse(text).version; } catch { v = text.trim(); }
  if (!isVersion(v)) throw new Error(`${src}: no version`);
  return v;
}

// ---------- the registry ----------
function isGitUrl(s) { return /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[\w.-]+@[\w.-]+:/.test(s); }
function unsafeUrl(s) {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return false;
  try {
    const u = new URL(s);
    return !!u.password || (/^https?:$/.test(u.protocol) && !!u.username);
  } catch { return true; }
}
function isGithubUrl(s) { return /(^|[@/])github\.com[:/]/.test(s); }

function loadRegistry(spec, env) {
  let file = spec;
  if (isGitUrl(spec)) {
    const dir = path.join(cacheDir(env), 'fleet', 'registry', crypto.createHash('sha256').update(spec).digest('hex').slice(0, 16));
    if (!fs.existsSync(path.join(dir, '.git'))) {
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      gitOk(['clone', '-q', '--template=', spec, dir], { env });
    }
    gitOk(['fetch', '-q', '--prune', 'origin'], { cwd: dir, env });
    const head = gitOk(['ls-remote', '--symref', 'origin', 'HEAD'], { cwd: dir, env });
    const m = head.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m);
    if (!m) throw new Error('registry repository: no default branch');
    const commit = gitOk(['rev-parse', '--verify', `refs/remotes/origin/${m[1]}^{commit}`], { cwd: dir, env });
    gitOk(['reset', '-q', '--hard', commit], { cwd: dir, env });
    file = path.join(dir, 'moskills-fleet.json');
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1) throw new Error(`registry version ${JSON.stringify(data.version)} is not known (1)`);
  if (!Array.isArray(data.projects)) throw new Error('registry has no "projects" list');
  return data.projects;
}

function checkEntries(projects, env) {
  const seen = new Set();
  return projects.map((e, i) => {
    const out = { index: i, entry: e, name: String((e && (e.repo || e.path)) || `entry ${i}`).replace(/[\0-\x1f]/g, '?') };
    const bad = msg => ({ ...out, error: `entry ${i}: ${msg}` });
    try { return checkEntry(e, out, bad, seen, env); } catch (x) { return bad(firstLine(x.message)); }
  });
}

function checkEntry(e, out, bad, seen, env) {
  {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return bad('not an object');
    if (('repo' in e) === ('path' in e)) return bad('needs exactly one of "repo" and "path"');
    if ('repo' in e) {
      if (typeof e.repo !== 'string' || !REPO_RE.test(e.repo) || e.repo.split('/').some(p => p === '.' || p === '..'))
        return bad(`"repo" is not owner/name: ${JSON.stringify(e.repo)}`);
    } else if (typeof e.path !== 'string' || /\0/.test(e.path) || !path.isAbsolute(e.path)) {
      return bad('"path" is not an absolute path');
    }
    if ('base' in e) {
      if (typeof e.base !== 'string' || /[\0-\x1f]/.test(e.base) || exec('git', ['check-ref-format', '--branch', e.base], { env }).status !== 0)
        return bad(`"base" is not a branch name: ${JSON.stringify(e.base)}`);
    }
    if ('sync' in e && typeof e.sync !== 'boolean') return bad('"sync" is not true or false');
    const key = e.repo ? `repo:${e.repo.toLowerCase()}` : `path:${path.resolve(e.path)}`;
    if (seen.has(key)) return bad(`${e.repo || e.path} is listed twice`);
    seen.add(key);
    return out;
  }
}

// ---------- gh ----------
function gh(args, env, timeout = NET_MS) { return exec('gh', args, { env, timeout }); }

function ghCheck(env) {
  if (!onPath('gh', env)) return 'moskills fleet: gh is not installed. Install the GitHub CLI and run gh auth login --with-token (fine-grained token).';
  if (gh(['auth', 'status'], env).status !== 0) return 'moskills fleet: gh is not logged in. Run gh auth login --with-token with a fine-grained token (Contents and Pull requests write).';
  return null;
}

function findPulls(repo, branch, env) {
  const r = gh(['pr', 'list', '-R', repo, '--head', branch, '--state', 'all', '--limit', '100',
    '--json', 'number,state,mergedAt,url,headRepositoryOwner'], env);
  if (r.timedOut || r.status !== 0) throw new Error(failure(r));
  const owner = repo.split('/')[0].toLowerCase();
  return JSON.parse(r.stdout || '[]')
    .filter(p => p.headRepositoryOwner && String(p.headRepositoryOwner.login).toLowerCase() === owner)
    .sort((a, b) => b.number - a.number);
}
function pullState(pulls) {
  return pulls.find(p => p.state === 'OPEN') ||
    pulls.find(p => p.state === 'MERGED' || p.mergedAt) ||
    pulls.find(p => p.state === 'CLOSED') || null;
}
function describePull(p, from, to) {
  if (p.state === 'OPEN') return `pull request open #${p.number}`;
  if (p.state === 'MERGED' || p.mergedAt) return `merged #${p.number}, base still v${from}`;
  return `declined v${to} (#${p.number})`;
}

// ---------- the push ----------
// Create the branch, never move it: an empty lease means "the ref must not exist".
function pushCreateOnly(cwd, branch, { env = process.env } = {}) {
  const ref = `refs/heads/${branch}`;
  const r = git(['push', '--porcelain', `--force-with-lease=${ref}:`, 'origin', `HEAD:${ref}`], { cwd, env });
  if (r.timedOut) return { result: 'error', message: 'time limit' };
  const line = (r.stdout.split('\n').find(l => l.includes(`:${ref}`)) || '');
  const flag = line.charAt(0);
  if (r.status === 0 && flag === '*') return { result: 'created' };
  if (flag === '=') return { result: 'same' };
  if (flag === '!' && /stale info|fetch first|already exists|non-fast-forward/.test(line)) return { result: 'exists' };
  return { result: 'error', message: firstLine(r.stderr || line || r.stdout) };
}

// ---------- the managed files ----------
function templateFor(dest) {
  const t = p => path.join(ROOT, 'templates', p);
  let m;
  if ((m = dest.match(/^\.claude\/standard\/([^/]+\.md)$/))) return t(`managed/${m[1]}`);
  if ((m = dest.match(/^\.agents\/rules\/moskills-([^/]+\.md)$/))) return t(`managed/${m[1]}`);
  if ((m = dest.match(/^\.claude\/commands\/(.+)$/))) return t(`claude/commands/${m[1]}`);
  if ((m = dest.match(/^\.(?:claude|agents)\/skills\/(.+)$/))) return t(`claude/skills/${m[1]}`);
  if (dest === '.claude/hooks/agent-guard.sh') return t('claude/hooks/agent-guard.sh');
  if ((m = dest.match(/^\.opencode\/(commands\/.+|plugins\/moskills\/index\.js)$/))) return t(`opencode/${m[1]}`);
  if (dest === '.agents/hooks/moskills-hook.cjs') return t('antigravity/hooks/moskills-hook.cjs');
  if (dest === '.agents/hooks.json') return t('antigravity/hooks.json');
  return null;
}

function keptFiles(syncOut) {
  const kept = new Map(); // path -> 'retired' | 'edited'; the retired warning wins
  for (const line of syncOut.split('\n')) {
    let m = line.match(/kept retired managed file you edited \(remove it yourself\): (.+)$/);
    if (m) { kept.set(m[1].trim(), 'retired'); continue; }
    m = line.match(/hand-edited managed file kept \(use --force to overwrite\): (.+)$/);
    if (m && kept.get(m[1].trim()) !== 'retired') kept.set(m[1].trim(), 'edited');
  }
  return kept;
}

// Refuse a project whose tracked files could make sync write or remove outside it.
function unsafePath(cwd, commit, env) {
  const tree = gitOk(['ls-tree', '-r', '-z', '--full-tree', commit], { cwd, env }).split('\0');
  const links = new Set();
  for (const entry of tree) {
    const m = entry.match(/^120000 \S+ \S+\t(.+)$/);
    if (!m) continue;
    const p = m[1];
    if (!p.includes('/') || /^\.(claude|agents|opencode)\//.test(p)) return p;
    links.add(p);
  }
  const sum = git(['show', `${commit}:.claude/standard/.manifest.sum`], { cwd, env });
  if (sum.status === 0) {
    for (const line of sum.stdout.split('\n')) {
      // Read the line as the shell does: the path starts after the first two spaces, whatever the hash.
      const cut = line.indexOf('  ');
      const dest = cut < 0 ? '' : line.slice(cut + 2);
      if (!dest) continue;
      if (path.isAbsolute(dest) || dest.split('/').includes('..')) return dest;
      // A line that passes through a link could make sync remove a file out of the project.
      const parts = dest.split('/');
      for (let i = 1; i <= parts.length; i++) if (links.has(parts.slice(0, i).join('/'))) return dest;
    }
  }
  return null;
}

// ---------- the pull request body ----------
function changelogLines(from, to) {
  let text = '';
  try { text = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8'); } catch { return []; }
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^## (\d+(?:\.\d+)*)\s*$/);
    if (!m || !versionLt(from, m[1]) || versionLt(to, m[1])) continue;
    let first = '';
    for (let j = i + 1; j < lines.length && !/^## /.test(lines[j]); j++) {
      const l = lines[j].trim();
      if (l && !l.startsWith('#')) { first = l; break; }
    }
    out.push(`- **${m[1]}**: ${first.replace(/^[-*]\s*/, '').slice(0, 240)}`);
  }
  return out;
}

function sanitize(text, worktree, env) {
  let s = String(text);
  const home = env.HOME || os.homedir();
  for (const [from, to] of [[worktree, '.'], [path.join(cacheDir(env), 'fleet'), '<fleet cache>'], [ROOT, 'moskills'], [home, '~']]) {
    if (from && from.length > 1) s = s.split(from).join(to);
  }
  return s;
}

function diffFor(worktree, dest, env) {
  const tpl = templateFor(dest);
  if (!tpl || !fs.existsSync(tpl)) return null;
  const r = exec('git', ['diff', '--no-index', '--no-color', `--src-prefix=a/`, `--dst-prefix=b/`, tpl, dest],
    { cwd: worktree, env });
  if (r.status !== 0 && r.status !== 1) return null; // 1 = the files differ, the normal result
  let d = sanitize(r.stdout, worktree, env).split(`a/moskills/templates/`).join('a/templates/');
  if (d.length > DIFF_MAX) d = `${d.slice(0, DIFF_MAX)}\n… (diff cut at ${DIFF_MAX} characters)\n`;
  return d;
}

function buildBody({ from, to, kept, doctor, olderPulls, worktree, env }) {
  const head = [
    `Brings the moskills standard of this project from v${from} to v${to}.`,
    '',
  ];
  const log = changelogLines(from, to);
  if (log.length) head.push('### What changed in moskills', '', ...log, '');
  // Status lines only: the worktree lines and the local sync line describe the runner, not the project.
  const status = sanitize(doctor, worktree, env).split('\n')
    .map(l => l.replace(/^\S+\s{2,}/, ''))
    .filter(l => l.trim() && !/^(worktrees?[: ]|local sync:|evolvebooks home:|run-state: ready)/.test(l));
  head.push('### moskills doctor', '', '```text', ...status.slice(0, 40), '```', '');
  const keptPart = [];
  if (kept.size) {
    keptPart.push('### Needs your decision', '',
      `The sync kept ${kept.size} managed file${kept.size === 1 ? '' : 's'} that this project changed. For each one, choose:`,
      '- overwrite it with the moskills version: `moskills sync --force`, then commit;',
      '- or keep the edit, and port the change into moskills so that every project gets it.', '');
    for (const [dest, kind] of kept) {
      if (kind === 'retired') {
        keptPart.push(`- \`${dest}\`: this version ships no template for it (retired). Remove it, or keep it as a file of the project.`);
        continue;
      }
      const d = diffFor(worktree, dest, env);
      keptPart.push(`- \`${dest}\`: template (a/) against this project (b/):`, '', '```diff', (d || '(no diff available)').trimEnd(), '```');
    }
    keptPart.push('');
  }
  const tail = [];
  if (olderPulls.length) tail.push(`Older sync pull request still open: ${olderPulls.map(n => `#${n}`).join(', ')}. This job does not close it.`, '');
  tail.push('Opened by moskills fleet sync. Merge is your decision.');

  let body = [...head, ...keptPart, ...tail].join('\n');
  if (body.length > BODY_MAX) {
    // Too long: list the kept files with no diff, then cut what is left, and keep the tail whole.
    const names = kept.size ? ['### Needs your decision', '', `${kept.size} kept file(s); diffs left out to fit GitHub:`,
      ...[...kept].map(([dest, kind]) => `- \`${dest}\`${kind === 'retired' ? ' (retired)' : ''}`), ''] : [];
    const end = '\n\n… (cut to fit GitHub)\n\n' + tail.join('\n');
    body = [...head, ...names].join('\n');
    if (body.length + end.length > BODY_MAX) body = body.slice(0, BODY_MAX - end.length) + end;
    else body += '\n' + tail.join('\n');
  }
  if (scanText('pull-request-body.md', body).length) {
    body = [...head, kept.size ? `### Needs your decision\n\n${kept.size} kept file(s). Diffs left out: the secret scan found a match. Run moskills doctor in the project.\n` : '', ...tail].join('\n');
  }
  if (scanText('pull-request-body.md', body).length) {
    body = `Brings the moskills standard of this project from v${from} to v${to}.\n\n${kept.size} kept file(s).\n\nDetails left out: the secret scan found a match.\n\nOpened by moskills fleet sync. Merge is your decision.\n`;
  }
  return body;
}

// ---------- one project ----------
// { missing: true } when the commit has no .moskills.json, { error } when it cannot be read.
function readRecord(cwd, rev, env) {
  const has = git(['cat-file', '-e', `${rev}:.moskills.json`], { cwd, env });
  if (has.timedOut) return { error: 'time limit' };
  if (has.status !== 0) return { missing: true };
  const r = git(['show', `${rev}:.moskills.json`], { cwd, env });
  if (r.timedOut || r.status !== 0) return { error: `cannot read .moskills.json: ${failure(r)}` };
  let data;
  try { data = JSON.parse(r.stdout); } catch { return { error: '.moskills.json is not valid JSON' }; }
  if (!data || !isVersion(data.version)) return { error: `.moskills.json has no valid version (${JSON.stringify(data && data.version)})` };
  return { version: data.version };
}

function pathEntry(e, target, env) {
  const p = e.path;
  if (!fs.existsSync(p)) return { line: 'skip: not on this runner' };
  let base = e.base;
  if (!base) base = ['main', 'master'].find(b => exec('git', ['-C', p, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`], { env }).status === 0);
  if (!base) return { line: `error: no base branch (main, master) in ${p}`, error: true };
  const rec = readRecord(p, `refs/heads/${base}`, env);
  if (rec.missing) return { line: 'report only: not installed (no remote)' };
  if (rec.error) return { line: `error: ${rec.error}`, error: true };
  const v = rec.version;
  return { line: `report only: v${v} (no remote)${v && versionLt(v, target) ? `, target v${target}` : ''}` };
}

function removeWorktrees(wc, env) {
  const list = git(['worktree', 'list', '--porcelain'], { cwd: wc, env }).stdout.split('\n\n');
  for (const block of list.slice(1)) {
    const m = block.match(/^worktree (.+)$/m);
    if (m) git(['worktree', 'remove', '--force', m[1]], { cwd: wc, env });
  }
  git(['worktree', 'prune'], { cwd: wc, env });
}

function repoEntry(e, ctx) {
  const { target, env, dryRun } = ctx;
  const [owner, name] = e.repo.split('/');
  const fleetDir = path.resolve(cacheDir(env), 'fleet');
  const wc = path.resolve(fleetDir, 'github.com', owner, name);
  if (!wc.startsWith(fleetDir + path.sep)) return { line: 'error: unsafe cache path', error: true };
  // A link in the cache could send the clone, or its removal, out of the cache.
  fs.mkdirSync(path.dirname(wc), { recursive: true });
  const realFleet = fs.realpathSync(fleetDir);
  if (fs.realpathSync(path.dirname(wc)) !== path.join(realFleet, 'github.com', owner) ||
      (fs.existsSync(wc) && fs.lstatSync(wc).isSymbolicLink())) return { line: 'error: unsafe cache path', error: true };
  const url = env.MOSKILLS_FLEET_GIT_BASE // tests: local bare repositories
    ? path.join(env.MOSKILLS_FLEET_GIT_BASE, owner, `${name}.git`)
    : `https://github.com/${owner}/${name}.git`;
  const branch = syncBranch(target);

  if (!fs.existsSync(path.join(wc, '.git'))) {
    fs.rmSync(wc, { recursive: true, force: true });
    gitOk(['clone', '-q', '--no-checkout', '--template=', url, wc], { env });
  }
  removeWorktrees(wc, env);
  gitOk(['fetch', '-q', '--prune', 'origin'], { cwd: wc, env });
  let base = e.base;
  if (!base) {
    const head = gitOk(['ls-remote', '--symref', 'origin', 'HEAD'], { cwd: wc, env });
    const m = head.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m);
    if (!m) return { line: 'error: no default branch on the remote', error: true };
    base = m[1];
  }
  const commit = git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`], { cwd: wc, env }).stdout.trim();
  if (!commit) return { line: `error: no branch ${base} on the remote`, error: true };

  const rec = readRecord(wc, commit, env);
  if (rec.missing) return { line: 'not installed' };
  if (rec.error) return { line: `error: ${rec.error}`, error: true };
  const from = rec.version;
  if (from === target) return { line: `current v${from}` };
  if (versionLt(target, from)) return { line: `project newer: v${from}, target v${target}` };
  if (e.sync === false) return { line: `behind: v${from} -> v${target} (sync off)` };

  const pulls = findPulls(e.repo, branch, env);
  const known = pullState(pulls);
  if (known) return { line: describePull(known, from, target) };
  const remoteBranch = gitOk(['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { cwd: wc, env });
  if (remoteBranch) return { line: `branch without pull request: delete ${branch} to retry` };
  if (dryRun) return { line: `would open a pull request: v${from} -> v${target}` };

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-fleet-'));
  const wt = path.join(tmpRoot, 'wt');
  try {
    gitOk(['worktree', 'add', '-q', '--detach', wt, commit], { cwd: wc, env });
    const unsafe = unsafePath(wc, commit, env);
    if (unsafe) return { line: `error: unsafe path: ${unsafe}`, error: true };

    const cli = env.MOSKILLS_FLEET_MOSKILLS || path.join(ROOT, 'moskills');
    // sync installs the Git hooks in the work clone, and commit runs them, whatever core.hooksPath
    // the runner sets for itself.
    const hooks = path.join(wc, '.git', 'hooks');
    const hookEnv = { ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: hooks };
    const s = exec('sh', [cli, 'sync', '--target', wt], { env: hookEnv, timeout: SYNC_MS, group: true });
    if (s.timedOut) return { line: 'error: time limit (moskills sync)', error: true };
    if (s.status !== 0) return { line: `error: moskills sync failed: ${firstLine(s.stderr || s.stdout)}`, error: true };
    let after = null;
    try { after = JSON.parse(fs.readFileSync(path.join(wt, '.moskills.json'), 'utf8')).version; } catch {}
    if (after !== target) return { line: 'error: sync did not update .moskills.json', error: true };
    const d = exec('sh', [path.join(ROOT, 'moskills'), 'doctor', '--target', wt], { env: hookEnv, timeout: SYNC_MS, group: true });
    if (d.timedOut) return { line: 'error: time limit (moskills doctor)', error: true };
    const doctor = `${d.stdout}${d.status ? `\n(doctor exit ${d.status})` : ''}`;

    if (!gitOk(['status', '--porcelain'], { cwd: wt, env })) return { line: `current v${target} (no file changed)` };
    gitOk(['add', '-A'], { cwd: wt, env });
    const c = exec('git', ['-c', `core.hooksPath=${hooks}`, '-c', 'commit.gpgsign=false', 'commit', '-q',
      '-m', `chore: sync moskills standard v${from} -> v${target}`, '-m', `Moskills-Fleet: v${target}`],
      { cwd: wt, env, timeout: SYNC_MS, group: true });
    if (c.timedOut || c.status !== 0) return { line: `error: commit refused: ${failure(c)}`, error: true };

    const push = pushCreateOnly(wt, branch, { env });
    if (push.result === 'exists') return { line: 'branch exists' };
    if (push.result === 'same') {
      const p = pullState(findPulls(e.repo, branch, env));
      return { line: p ? describePull(p, from, target) : 'branch exists' };
    }
    if (push.result !== 'created') return { line: `error: push failed: ${push.message}`, error: true };

    const kept = keptFiles(s.stdout + '\n' + s.stderr);
    const older = [];
    const all = gh(['pr', 'list', '-R', e.repo, '--state', 'open', '--limit', '100', '--json', 'number,headRefName'], env);
    if (all.status === 0) {
      try { for (const p of JSON.parse(all.stdout)) if (/^chore\/moskills-sync-v/.test(p.headRefName || '') && p.headRefName !== branch) older.push(p.number); } catch {}
    }
    const body = buildBody({ from, to: target, kept, doctor, olderPulls: older, worktree: wt, env });
    const bodyFile = path.join(tmpRoot, 'body.md');
    fs.writeFileSync(bodyFile, body);
    const title = `${kept.size ? '[needs decision] ' : ''}chore: sync moskills standard v${from} -> v${target}`;
    const args = ['pr', 'create', '-R', e.repo, '--base', base, '--head', branch, '--title', title, '--body-file', bodyFile];
    let pr = gh(kept.size ? [...args, '--draft'] : args, env);
    if (pr.status !== 0 && kept.size && /draft/i.test(pr.stderr)) pr = gh(args, env);
    if (pr.timedOut) return { line: 'error: gh pr create: time limit', error: true };
    if (pr.status !== 0) {
      if (/already exists/i.test(pr.stderr)) {
        const p = pullState(findPulls(e.repo, branch, env));
        if (p) return { line: describePull(p, from, target) };
      }
      return { line: `error: gh pr create failed: ${firstLine(pr.stderr)}`, error: true };
    }
    const n = (pr.stdout.match(/\/pull\/(\d+)/) || [])[1] || '?';
    const note = kept.size ? `, needs decision (${kept.size} kept file${kept.size === 1 ? '' : 's'})` : '';
    return { line: `pull request #${n}: v${from} -> v${target}${note}` };
  } finally {
    git(['worktree', 'remove', '--force', wt], { cwd: wc, env });
    git(['worktree', 'prune'], { cwd: wc, env });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// ---------- commands ----------
function parseArgs(argv) {
  const o = { cmd: argv[0], registry: null, dryRun: false, only: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (typeof v !== 'string' || !v || v.startsWith('-')) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--registry') o.registry = value();
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--only') o.only = value();
    else if (a === '-h' || a === '--help' || a === 'help') o.help = true;
    else throw new Error(`unknown option: ${a}`);
  }
  return o;
}

async function cmdSync(o, env, out, err) {
  if (!o.registry) { err.write('moskills fleet sync: --registry <file|git URL> is required\n'); return 1; }
  if (unsafeUrl(o.registry)) { err.write('moskills fleet: the registry URL holds a user name or password; use a URL without them\n'); return 1; }
  let target;
  try { target = await readLatest(env); } catch (e) {
    err.write(`moskills fleet: cannot read the latest moskills version (${e.message}); no pull request opened\n`);
    return 1;
  }
  if (target !== INSTALL) {
    err.write(`moskills fleet: install v${INSTALL} is not the latest v${target}; run npx -y --prefer-online moskills@latest fleet sync\n`);
    return 1;
  }
  if (!exec('git', ['config', 'user.email'], { env }).stdout.trim()) {
    err.write('moskills fleet: git has no user.email on this runner; run git config --global user.email <address>\n');
    return 1;
  }
  let ghChecked = false;
  if (isGitUrl(o.registry) && isGithubUrl(o.registry)) {
    const msg = ghCheck(env);
    if (msg) { err.write(msg + '\n'); return 1; }
    ghChecked = true;
  }
  let entries;
  try { entries = checkEntries(loadRegistry(o.registry, env), env); } catch (e) {
    err.write(`moskills fleet: cannot read the registry: ${e.message}\n`);
    return 1;
  }
  if (o.only) {
    entries = entries.filter(x => x.entry && x.entry.repo === o.only);
    if (!entries.length) { err.write(`moskills fleet: ${o.only} is not in the registry\n`); return 1; }
  }
  if (!ghChecked && entries.some(x => !x.error && x.entry.repo)) {
    const msg = ghCheck(env);
    if (msg) { err.write(msg + '\n'); return 1; }
  }

  out.write(`moskills fleet sync: target v${target}, ${entries.length} project${entries.length === 1 ? '' : 's'}${o.dryRun ? ' (dry run)' : ''}\n`);
  let errors = 0;
  const width = Math.min(40, Math.max(...entries.map(x => String(x.name).length)) + 2);
  for (const x of entries) {
    let res;
    if (x.error) res = { line: `error: ${x.error}`, error: true };
    else {
      try {
        res = x.entry.path ? pathEntry(x.entry, target, env) : repoEntry(x.entry, { target, env, dryRun: o.dryRun });
      } catch (e) {
        res = { line: `error: ${firstLine(e.message)}`, error: true };
      }
    }
    if (res.error) errors++;
    out.write(`${String(x.name).padEnd(width)}${res.line}\n`);
  }
  return errors ? 1 : 0;
}

function withLock(o, env, out, err, argv) {
  if (env.MOSKILLS_FLEET_LOCKED === '1') return null;
  const dir = path.join(cacheDir(env), 'fleet');
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, '.lock');
  if (onPath('flock', env)) {
    const r = spawnSync('flock', ['-n', '-E', String(LOCK_BUSY), lock, process.execPath, __filename, ...argv],
      { env: { ...env, MOSKILLS_FLEET_LOCKED: '1' }, stdio: 'inherit' });
    if (r.status === LOCK_BUSY) { out.write('moskills fleet: another fleet sync is running\n'); return 0; }
    return r.status === null ? 1 : r.status;
  }
  // No flock: a lock folder, never taken over.
  const folder = `${lock}.d`;
  const ownerFile = path.join(folder, 'owner.json');
  const me = { pid: process.pid, host: os.hostname() };
  try {
    fs.mkdirSync(folder);
  } catch {
    let owner = null;
    try { owner = JSON.parse(fs.readFileSync(ownerFile, 'utf8')); } catch {}
    if (!owner || typeof owner.host !== 'string' || !Number.isInteger(owner.pid)) {
      // A run that stopped between mkdir and the owner file, or a file of something else.
      err.write(`moskills fleet: lock without a valid owner: remove ${folder} when no fleet sync runs\n`);
      return 1;
    }
    let alive = owner.host !== os.hostname();
    if (!alive) { try { process.kill(owner.pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; } }
    if (alive) { out.write('moskills fleet: another fleet sync is running\n'); return 0; }
    err.write(`moskills fleet: stale lock: remove ${folder}\n`);
    return 1;
  }
  fs.writeFileSync(ownerFile, JSON.stringify(me));
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try { const o = JSON.parse(fs.readFileSync(ownerFile, 'utf8')); if (o.pid !== me.pid || o.host !== me.host) return; } catch { return; }
    fs.rmSync(folder, { recursive: true, force: true });
  };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { release(); process.exit(130); });
  return null;
}

function systemdEscape(s) { return String(s).replace(/%/g, '%%').replace(/\$/g, '$$$$'); }

function cmdSchedule(o, env, out, err) {
  if (!o.registry || !isGitUrl(o.registry)) { err.write('moskills fleet schedule: --registry <git URL> is required\n'); return 1; }
  if (unsafeUrl(o.registry)) { err.write('moskills fleet: the registry URL holds a user name or password; use a URL without them\n'); return 1; }
  // The URL goes into a systemd unit as one argument: allow only the characters of a plain git URL.
  if (!/^[A-Za-z0-9._~:\/@+-]+$/.test(o.registry)) { err.write('moskills fleet schedule: the registry URL may hold only letters, digits and . _ ~ : / @ + -\n'); return 1; }
  const npx = onPath('npx', env);
  if (!npx) { err.write('moskills fleet schedule: npx is not on PATH (install Node.js 18+)\n'); return 1; }
  if (/\s/.test(npx)) { err.write(`moskills fleet schedule: the path of npx has a space: ${npx}\n`); return 1; }
  const unitDir = env.MOSKILLS_SYSTEMD_DIR || path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user');
  const dirs = [];
  for (const tool of ['node', 'npx', 'gh', 'git', 'flock', 'sh']) {
    const p = onPath(tool, env);
    if (p && !dirs.includes(path.dirname(p))) dirs.push(path.dirname(p));
  }
  for (const d of ['/usr/local/bin', '/usr/bin', '/bin']) if (!dirs.includes(d)) dirs.push(d);
  const log = path.join(cacheDir(env), 'fleet', 'last-run.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.mkdirSync(unitDir, { recursive: true });
  const service = [
    '[Unit]',
    'Description=moskills fleet sync: one pull request per project that is behind',
    'Wants=network-online.target',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=oneshot',
    `Environment=PATH=${systemdEscape(dirs.join(':'))}`,
    `ExecStart=${systemdEscape(npx)} -y --prefer-online moskills@latest fleet sync --registry ${systemdEscape(o.registry)}`,
    `StandardOutput=truncate:${systemdEscape(log)}`,
    'StandardError=inherit',
    '',
  ].join('\n');
  const timer = [
    '[Unit]',
    'Description=Daily moskills fleet sync',
    '',
    '[Timer]',
    'OnCalendar=*-*-* 07:30',
    'Persistent=true',
    '',
    '[Install]',
    'WantedBy=timers.target',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(unitDir, 'moskills-fleet.service'), service);
  fs.writeFileSync(path.join(unitDir, 'moskills-fleet.timer'), timer);
  out.write(`Wrote ${path.join(unitDir, 'moskills-fleet.service')} and moskills-fleet.timer (daily at 07:30).\n`);
  if (env.MOSKILLS_NO_SYSTEMCTL !== '1' && onPath('systemctl', env)) {
    const a = exec('systemctl', ['--user', 'daemon-reload'], { env });
    const b = exec('systemctl', ['--user', 'enable', '--now', 'moskills-fleet.timer'], { env });
    if (a.status || b.status) err.write(`moskills fleet: systemctl failed: ${firstLine(a.stderr || b.stderr)}\n`);
    else out.write('Timer on: systemctl --user list-timers moskills-fleet.timer\n');
  }
  out.write(`Log of each run: ${log}\n`);
  out.write('Two steps for you (this command runs neither):\n');
  out.write(`  1. loginctl enable-linger ${os.userInfo().username}   (the timer then runs without a login)\n`);
  out.write('  2. a fine-grained token for the registry repositories only (Contents and Pull requests: write), then gh auth login --with-token < token-file\n');
  out.write('Try it first: npx -y moskills@latest fleet sync --registry <URL> --dry-run\n');
  return 0;
}

async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { stderr.write(`moskills fleet: ${e.message}\n${USAGE}\n`); return 1; }
  if (o.help || !o.cmd || o.cmd === 'help' || o.cmd === '--help' || o.cmd === '-h') { stdout.write(USAGE + '\n'); return o.cmd ? 0 : 1; }
  if (o.cmd === 'schedule') return cmdSchedule(o, env, stdout, stderr);
  if (o.cmd !== 'sync') { stderr.write(`moskills fleet: unknown command ${o.cmd}\n${USAGE}\n`); return 1; }
  const locked = withLock(o, env, stdout, stderr, argv);
  if (locked !== null) return locked;
  return cmdSync(o, env, stdout, stderr);
}

module.exports = { main, pushCreateOnly, versionLt, checkEntries, keptFiles, templateFor, unsafePath, buildBody };

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; },
    e => { process.stderr.write(`moskills fleet: ${e.message}\n`); process.exitCode = 1; });
}
