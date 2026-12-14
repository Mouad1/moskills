'use strict';
// Secret check run by code, not by the agent.
// - Git pre-commit (--staged, the default): scans the lines a commit adds.
//   Exit 1 when a secret is found, so git refuses the commit.
// - moskills doctor (--tracked-env): scans env files that git tracks.
// The built-in patterns always run. gitleaks runs too when it is on PATH
// (MOSKILLS_SECRET_SCANNER=builtin turns it off). A finding never prints the
// full value: the report lands in terminals, CI logs and agent transcripts.
// An added line that contains `moskills-allow-secret` or `gitleaks:allow`
// is skipped. MOSKILLS_NO_SECRET_SCAN=1 skips the whole check, with a warning.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// High-confidence formats only: a false positive blocks a commit.
const PATTERNS = [
  { id: 'private-key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/ },
  { id: 'aws-access-key-id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { id: 'gitlab-token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'slack-token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'stripe-live-key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/ },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{32,}\b/ },
  { id: 'openai-key', re: /\bsk-(?:proj-|svcacct-)[A-Za-z0-9_-]{40,}\b|\bsk-[A-Za-z0-9]{48}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { id: 'sendgrid-key', re: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}\b/ },
];

// scheme://user:password@host with a real-looking password.
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:([^\s/@'"`]+)@[^\s/'"`]+/i;

// KEY=value in env files, where the key name says it holds a secret.
const ENV_SECRET_KEY = /(?:SECRET(?:_?KEY)?|TOKEN|PASSWORD|PASSWD|PWD|(?:API|PRIVATE|ACCESS|SIGNING|ENCRYPTION|AUTH)_?KEY|CREDENTIALS?|DSN)$/i;
const ENV_ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

const ALLOW = /moskills-allow-secret|gitleaks:allow/;
const MAX_BYTES = 1024 * 1024;

function isPlaceholder(value) {
  const v = String(value).trim().replace(/^['"]|['"]$/g, '');
  if (v.length < 8) return true;
  if (/^(?:\$\{.*\}|\$\(.*\)|\$[A-Za-z_][A-Za-z0-9_]*|<[^>]*>|\{\{.*\}\}|%[A-Za-z_]+%)$/.test(v)) return true;
  if (/^[x*•.\-_]+$/i.test(v)) return true;
  return /^(?:change[-_ ]?me|your[-_].*|replace[-_].*|example.*|placeholder.*|dummy.*|test.*|sample.*|secret|password|passwd|redacted|none|null|undefined|todo|fixme)$/i.test(v);
}

// .env, .env.local, prod.env, ... but not .env.example and its kin.
function isEnvFile(file) {
  const base = path.basename(file).toLowerCase();
  if (/\.(?:example|sample|template|dist|defaults?|schema)$/.test(base)) return false;
  return base === '.env' || base.startsWith('.env.') || base.endsWith('.env');
}

function redact(value) {
  const v = String(value);
  return `${v.slice(0, 4)}… (${v.length} chars)`;
}

// Findings for one added line. `file` decides whether the env rule applies.
function scanLine(file, line) {
  if (ALLOW.test(line)) return [];
  const found = [];
  for (const { id, re } of PATTERNS) {
    const m = line.match(re);
    if (m) found.push({ rule: id, sample: redact(m[0]) });
  }
  const url = line.match(URL_CREDENTIALS);
  if (url && !isPlaceholder(url[1]) && !/^(?:pass|pwd|pw|password\d*)$/i.test(url[1])) {
    found.push({ rule: 'credentials-in-url', sample: redact(url[0]) });
  }
  if (isEnvFile(file)) {
    const kv = line.match(ENV_ASSIGNMENT);
    if (kv && ENV_SECRET_KEY.test(kv[1]) && !isPlaceholder(kv[2].replace(/\s+#.*$/, ''))) {
      found.push({ rule: 'env-secret-value', sample: `${kv[1]}=${redact(kv[2].trim())}` });
    }
  }
  return found;
}

function scanText(file, text, firstLine = 1) {
  const out = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    for (const f of scanLine(file, line)) out.push({ file, line: firstLine + i, ...f });
  });
  return out;
}

// Added lines of the staged diff, with their new line numbers.
function parseDiff(diff) {
  const added = [];
  let file = null;
  let lineNo = 0;
  for (const raw of String(diff).split('\n')) {
    if (raw.startsWith('+++ ')) {
      const p = raw.slice(4).replace(/^"(.*)"$/, '$1');
      file = p === '/dev/null' ? null : p.replace(/^b\//, '');
      continue;
    }
    if (raw.startsWith('--- ') || raw.startsWith('diff --git') || raw.startsWith('index ')) continue;
    const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) { lineNo = Number(hunk[1]); continue; }
    if (!file) continue;
    if (raw.startsWith('+')) { added.push({ file, line: lineNo, text: raw.slice(1) }); lineNo++; }
    else if (!raw.startsWith('-') && !raw.startsWith('\\')) lineNo++;
  }
  return added;
}

function git(cwd, args, opts = {}) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

function scanStaged(cwd) {
  const r = git(cwd, ['diff', '--cached', '--no-color', '--no-ext-diff', '-U0', '--diff-filter=ACMR']);
  if (r.status !== 0) throw new Error(`git diff --cached failed: ${(r.stderr || '').trim()}`);
  const out = [];
  for (const a of parseDiff(r.stdout)) {
    if (a.text.length > MAX_BYTES) continue;
    for (const f of scanLine(a.file, a.text)) out.push({ file: a.file, line: a.line, ...f });
  }
  return out;
}

function scanTrackedEnv(cwd) {
  const r = git(cwd, ['ls-files', '-z']);
  if (r.status !== 0) throw new Error('not a git repository');
  const out = [];
  for (const file of r.stdout.split('\0').filter(Boolean).filter(isEnvFile)) {
    let text;
    try {
      const abs = path.join(cwd, file);
      if (fs.statSync(abs).size > MAX_BYTES) continue;
      text = fs.readFileSync(abs, 'utf8');
    } catch { continue; }
    out.push(...scanText(file, text));
  }
  return out;
}

// gitleaks on the staged changes: 'clean', 'leaks', or 'unavailable'.
function runGitleaks(cwd, env = process.env) {
  if (env.MOSKILLS_SECRET_SCANNER === 'builtin') return { state: 'unavailable' };
  const probe = spawnSync('gitleaks', ['version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { state: 'unavailable' };
  const common = ['--staged', '--redact', '--no-banner', '--exit-code', '3'];
  let r = spawnSync('gitleaks', ['git', ...common], { cwd, encoding: 'utf8' });
  if (r.status !== 3 && r.status !== 0) r = spawnSync('gitleaks', ['protect', ...common], { cwd, encoding: 'utf8' });
  if (r.status === 3) return { state: 'leaks', output: `${r.stdout || ''}${r.stderr || ''}`.trim() };
  if (r.status === 0) return { state: 'clean' };
  return { state: 'unavailable' };
}

function report(findings, out) {
  for (const f of findings) out.write(`  ${f.file}:${f.line}  ${f.rule}  ${f.sample}\n`);
}

const FIX = [
  'Fix: remove the value and read it from an environment variable instead.',
  'If this value was ever pushed or shared, rotate the key first: deleting it from git does not revoke it.',
  'A false positive: add `moskills-allow-secret` in a comment on that line.',
];

const HELP = `moskills secret-scan — refuse a commit that adds a secret.

  secret-scan [--staged]   Scan the lines staged for commit (git pre-commit). Exit 1 on a finding.
  secret-scan --tracked-env  Scan env files tracked by git (moskills doctor). Exit 1 on a finding.
  secret-scan --scanner    Print which scanners run: built-in, or built-in + gitleaks.

Built-in patterns always run; gitleaks runs too when it is installed.
Values are never printed in full. Skip one line with a moskills-allow-secret comment.
Env: MOSKILLS_NO_SECRET_SCAN=1 skips the check; MOSKILLS_SECRET_SCANNER=builtin skips gitleaks.
`;

function main(argv, { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (argv.some((a) => a === '--help' || a === '-h' || a === 'help')) { stdout.write(HELP); return 0; }
  if (argv.includes('--scanner')) {
    const probe = env.MOSKILLS_SECRET_SCANNER === 'builtin' ? { error: true } : spawnSync('gitleaks', ['version'], { encoding: 'utf8' });
    stdout.write(!probe.error && probe.status === 0 ? 'built-in + gitleaks\n' : 'built-in\n');
    return 0;
  }
  if (env.MOSKILLS_NO_SECRET_SCAN === '1') {
    stderr.write('moskills secret-scan: skipped (MOSKILLS_NO_SECRET_SCAN=1)\n');
    return 0;
  }
  try {
    if (argv.includes('--tracked-env')) {
      const findings = scanTrackedEnv(cwd);
      if (!findings.length) { stdout.write('secrets: no secret values in tracked env files\n'); return 0; }
      stdout.write(`secrets: ${findings.length} secret value(s) in env files tracked by git\n`);
      report(findings, stdout);
      stdout.write('  Fix: untrack the file (git rm --cached <file>), add it to .gitignore, then rotate those keys.\n');
      return 1;
    }
    const findings = scanStaged(cwd);
    const leaks = runGitleaks(cwd, env);
    const blocked = Boolean(findings.length || leaks.state === 'leaks');
    try {
      const { recordTraceEvent } = require('./trace.cjs');
      recordTraceEvent(cwd, {
        sessionId: 'git-pre-commit',
        category: 'gate',
        kind: 'gate.secret',
        status: blocked ? 'blocked' : 'ok',
        what: {
          title: blocked ? 'Gate · secret-scan BLOCKED' : 'Gate · secret-scan clean',
          action: 'secret-scan --staged',
          summary: blocked
            ? `${findings.length} built-in finding(s)${leaks.state === 'leaks' ? ' + gitleaks match' : ''}`
            : 'No secrets detected in staged diff',
        },
        where: { host: 'git', agent: 'moskills', cwd, files: Array.from(new Set(findings.map((f) => f.file))) },
        why: {
          trigger: 'git-pre-commit',
          reason: blocked ? 'Staged diff contains a high-confidence secret pattern' : 'Pre-commit secret scan passed',
          ruleIds: Array.from(new Set(findings.map((f) => f.rule))),
        },
      }, { env });
    } catch {
      // fail open
    }
    if (!blocked) return 0;
    stderr.write('moskills secret-scan: this commit adds a secret. The commit is refused.\n');
    report(findings, stderr);
    if (leaks.state === 'leaks') stderr.write(`gitleaks:\n${leaks.output}\n`);
    for (const line of FIX) stderr.write(`${line}\n`);
    return 1;
  } catch (e) {
    stderr.write(`moskills secret-scan: ${e.message}\n`);
    return 2;
  }
}

module.exports = { scanLine, scanText, parseDiff, isEnvFile, isPlaceholder, redact, PATTERNS, main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
