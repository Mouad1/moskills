'use strict';
// Secret check run by code (lib/secret-scan.cjs), the pre-commit guard that
// calls it, and the doctor lines that report it. Fixtures are built at run
// time, so this file holds no string that a secret scanner would flag.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const scan = require('../lib/secret-scan.cjs');

const root = path.resolve(__dirname, '..');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills secret-scan '));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const fake = {
  stripe: 'sk_' + 'live_' + 'Ab1'.repeat(9),
  aws: 'AK' + 'IA' + 'Q'.repeat(16),
  github: 'gh' + 'p_' + 'a1B2'.repeat(9),
  anthropic: 'sk-' + 'ant-' + 'x9Y8'.repeat(10),
  key: '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----',
  dbUrl: 'postgres://' + 'admin:' + 'Zq81vR27kLm' + '@db.internal:5432/prod',
};
// A random-looking value for env-file lines, split so scanners skip this file.
const value = ['9fK2', 'mQ7x', 'L0pW', '3zR8'].join('');

const env = { ...process.env, MOSKILLS_SECRET_SCANNER: 'builtin', MOSKILLS_NO_SECRET_SCAN: '0' };
const sh = (cwd, cmd, extra = {}) => spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', env: { ...env, ...extra } });

function repo(name) {
  const dir = path.join(scratch, name);
  fs.mkdirSync(dir, { recursive: true });
  const r = sh(dir, 'git init -q && git config user.email t@example.com && git config user.name t && git config commit.gpgsign false');
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

test('each built-in pattern finds its secret and never prints the full value', () => {
  for (const [name, value] of Object.entries(fake)) {
    const found = scan.scanLine('src/config.js', `const x = "${value}";`);
    assert.equal(found.length >= 1, true, `${name} not found`);
    for (const f of found) assert.equal(f.sample.includes(value), false, `${name} printed in full`);
  }
});

test('placeholders, env references and allowed lines are not findings', () => {
  const clean = [
    'const key = process.env.STRIPE_SECRET_KEY;',
    'url: postgres://user:password@localhost:5432/dev',
    'url: postgres://user:${DB_PASSWORD}@db:5432/app',
    `const x = "${fake.stripe}"; // moskills-allow-secret`,
    'sk_live_ is the prefix of a live Stripe key',
  ];
  for (const line of clean) assert.deepEqual(scan.scanLine('src/a.js', line), [], line);
});

test('the env rule applies to env files only, and skips placeholders', () => {
  assert.equal(scan.isEnvFile('.env'), true);
  assert.equal(scan.isEnvFile('apps/web/.env.production'), true);
  assert.equal(scan.isEnvFile('.env.example'), false);
  assert.equal(scan.isEnvFile('src/env.js'), false);
  assert.equal(scan.scanLine('.env', `API_TOKEN=${value}`).length, 1);
  assert.equal(scan.scanLine('.env', 'API_TOKEN=changeme').length, 0);
  assert.equal(scan.scanLine('.env', 'DB_PASSWORD=').length, 0);
  assert.equal(scan.scanLine('.env', 'PORT=3000').length, 0);
  assert.equal(scan.scanLine('src/app.js', `API_TOKEN=${value}`).length, 0);
});

test('parseDiff returns only added lines, with their new line numbers', () => {
  const diff = [
    'diff --git a/a.js b/a.js', 'index 1..2 100644', '--- a/a.js', '+++ b/a.js',
    '@@ -3,0 +4,2 @@', '+one', '+two', '@@ -10 +12 @@', '-old', '+new',
  ].join('\n');
  assert.deepEqual(scan.parseDiff(diff), [
    { file: 'a.js', line: 4, text: 'one' },
    { file: 'a.js', line: 5, text: 'two' },
    { file: 'a.js', line: 12, text: 'new' },
  ]);
});

test('--staged refuses a commit that adds a secret and names the file and line', () => {
  const dir = repo('staged');
  fs.writeFileSync(path.join(dir, 'pay.js'), `// pay\nconst k = "${fake.stripe}";\n`);
  sh(dir, 'git add pay.js');
  const r = sh(dir, `node "${root}/lib/secret-scan.cjs" --staged`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /pay\.js:2\s+stripe-live-key/);
  assert.match(r.stderr, /rotate the key/);
  assert.equal(r.stderr.includes(fake.stripe), false);
});

test('--staged ignores a secret already committed and checks only added lines', () => {
  const dir = repo('old-secret');
  fs.writeFileSync(path.join(dir, 'a.js'), `const k = "${fake.aws}"; // moskills-allow-secret\n`);
  sh(dir, 'git add a.js && git commit -qm init --no-verify');
  fs.appendFileSync(path.join(dir, 'a.js'), 'const ok = 1;\n');
  sh(dir, 'git add a.js');
  assert.equal(sh(dir, `node "${root}/lib/secret-scan.cjs" --staged`).status, 0);
});

test('MOSKILLS_NO_SECRET_SCAN=1 skips the check with a warning', () => {
  const dir = repo('bypass');
  fs.writeFileSync(path.join(dir, 'a.js'), `const k = "${fake.github}";\n`);
  sh(dir, 'git add a.js');
  const r = sh(dir, `node "${root}/lib/secret-scan.cjs" --staged`, { MOSKILLS_NO_SECRET_SCAN: '1' });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /skipped/);
});

test('--tracked-env reports secret values in env files that git tracks', () => {
  const dir = repo('tracked-env');
  fs.writeFileSync(path.join(dir, '.env'), `PORT=3000\nSTRIPE_SECRET_KEY=${value}aa\n`);
  fs.writeFileSync(path.join(dir, '.env.example'), `STRIPE_SECRET_KEY=${value}aa\n`);
  sh(dir, 'git add -f .env .env.example');
  const r = sh(dir, `node "${root}/lib/secret-scan.cjs" --tracked-env`);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /\.env:2\s+env-secret-value/);
  assert.equal(r.stdout.includes('.env.example'), false);
});

test('the pre-commit guard refuses a staged secret and passes a clean commit', () => {
  const dir = repo('guard');
  fs.mkdirSync(path.join(dir, '.claude/hooks'), { recursive: true });
  fs.copyFileSync(path.join(root, 'templates/claude/hooks/agent-guard.sh'), path.join(dir, '.claude/hooks/agent-guard.sh'));
  fs.writeFileSync(path.join(dir, '.claude/hooks/moskills-root'), `${root}\n`);
  fs.writeFileSync(path.join(dir, 'ok.js'), 'const a = process.env.API_KEY;\n');
  sh(dir, 'git add ok.js');
  const clean = sh(dir, 'sh .claude/hooks/agent-guard.sh');
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  fs.writeFileSync(path.join(dir, 'bad.js'), `const k = "${fake.anthropic}";\n`);
  sh(dir, 'git add bad.js');
  const blocked = sh(dir, 'sh .claude/hooks/agent-guard.sh');
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /secret found in staged changes/);
  assert.match(blocked.stderr, /bad\.js:1\s+anthropic-key/);
});

test('doctor reports the secret-scan lock and fails on a tracked env secret', () => {
  const dir = repo('doctor');
  const home = path.join(scratch, 'doctor-home');
  fs.mkdirSync(home, { recursive: true });
  const init = sh(dir, `sh "${root}/moskills" init --target .`, { HOME: home });
  assert.equal(init.status, 0, init.stdout + init.stderr);
  const ok = sh(dir, `sh "${root}/moskills" doctor --target .`, { HOME: home });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /lock secret-scan: hard \(git pre-commit, built-in\)/);
  assert.match(ok.stdout, /\.env is not ignored by git/);
  fs.writeFileSync(path.join(dir, '.env'), `API_TOKEN=${value}\n`);
  sh(dir, 'git add -f .env');
  const bad = sh(dir, `sh "${root}/moskills" doctor --target .`, { HOME: home });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout, /secret value\(s\) in env files tracked by git/);
});

test('doctor outside a git repository stays clean and reports the lock as missing', () => {
  const dir = path.join(scratch, 'no-git');
  const home = path.join(scratch, 'no-git-home');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const nogit = { HOME: home, GIT_CEILING_DIRECTORIES: scratch };
  assert.equal(sh(dir, `sh "${root}/moskills" init --target .`, nogit).status, 0);
  const r = sh(dir, `sh "${root}/moskills" doctor --target .`, nogit);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /lock secret-scan: missing \(not a git repository\)/);
});

test('the npm launcher runs secret-scan without a shell', () => {
  const r = spawnSync(process.execPath, [path.join(root, 'bin/moskills.cjs'), 'secret-scan', '--help'], { encoding: 'utf8', env });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /refuse a commit that adds a secret/);
});
