'use strict';
// Release page text from CHANGELOG.md, so the GitHub release always says what
// the changelog says. Works in any repository that keeps a CHANGELOG.md with
// one `## <version>` heading per release (Keep a Changelog style).
// - release-notes [<version>]: print the release body for that version.
//   Headings move up one level (### Added -> ## Added), and a footer adds the
//   install line (only when npm has that version) and the compare link.
// - --check: exit 1 when the version has no section or an empty one.
// - --cut <version>: rename `## Unreleased` to `## <version>` and start a new
//   empty Unreleased section. Exit 1 when Unreleased is missing or empty.
// No dependencies. The GitHub workflow runs it on every pushed tag.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const VERSION_HEADING = /^##\s+\[?v?([^\]\s]+)\]?(?:\s+[-–—(].*)?\s*$/;

function headingVersion(line) {
  const m = String(line).match(VERSION_HEADING);
  return m ? m[1] : null;
}

// Lines of `## <version>` up to the next `## ` heading (code fences respected).
function findSection(text, version) {
  const lines = String(text).split(/\r?\n/);
  const want = String(version).replace(/^v/, '').toLowerCase();
  let start = -1;
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence;
    if (fence || !lines[i].startsWith('## ')) continue;
    if (start !== -1) return { start, end: i, lines };
    const v = headingVersion(lines[i]);
    if (v && v.toLowerCase() === want) start = i;
  }
  return start === -1 ? null : { start, end: lines.length, lines };
}

function sectionBody(text, version) {
  const s = findSection(text, version);
  if (!s) return null;
  return s.lines.slice(s.start + 1, s.end).join('\n').trim();
}

// ### -> ##, #### -> ###, outside code fences, so the release page reads well.
function promoteHeadings(body) {
  let fence = false;
  return body.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (!fence && /^#{3,6}\s/.test(line)) return line.slice(1);
    return line;
  }).join('\n');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function git(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}

// owner/name from GITHUB_REPOSITORY or the origin remote URL.
function githubRepo(cwd, env = process.env) {
  if (env.GITHUB_REPOSITORY) return env.GITHUB_REPOSITORY;
  const url = git(cwd, ['remote', 'get-url', 'origin']);
  const m = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
  return m ? m[1] : '';
}

// The newest version tag older than `tag`, by version order.
function previousTag(cwd, tag) {
  const tags = git(cwd, ['tag', '--list', 'v*', '--sort=-v:refname']).split('\n').filter(Boolean);
  const i = tags.indexOf(tag);
  if (i !== -1) return tags[i + 1] || '';
  return tags.find((t) => compareVersions(t, tag) < 0) || '';
}

function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    if (pa[i] === pb[i]) continue;
    if (typeof pa[i] === 'number' && typeof pb[i] === 'number') return pa[i] - pb[i];
    return String(pa[i]) < String(pb[i]) ? -1 : 1;
  }
  return 0;
}

// Is <name>@<version> on the npm registry? MOSKILLS_NPM_PUBLISHED=yes|no
// answers without the network (tests). npm missing or offline counts as no.
function onNpm(name, version, env) {
  if (env.MOSKILLS_NPM_PUBLISHED === 'yes') return true;
  if (env.MOSKILLS_NPM_PUBLISHED === 'no') return false;
  const r = spawnSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8', timeout: 20000, shell: process.platform === 'win32' });
  return r.status === 0 && r.stdout.trim() === version;
}

function footer(cwd, version, tag, env) {
  const out = [];
  const pkg = readJson(path.join(cwd, 'package.json'));
  if (pkg && pkg.name && !pkg.private) {
    if (onNpm(pkg.name, version, env)) out.push(`**Install:** \`npm install ${pkg.bin ? '-g ' : ''}${pkg.name}@${version}\``);
    else out.push(`**Not on npm:** ${pkg.name} ${version} was not published to the npm registry.`);
  }
  const repo = githubRepo(cwd, env);
  const prev = previousTag(cwd, tag);
  if (repo && prev) out.push(`**Full changelog:** https://github.com/${repo}/compare/${prev}...${tag}`);
  return out;
}

function releaseBody(text, version, { cwd = process.cwd(), tag = `v${version}`, env = process.env } = {}) {
  const body = sectionBody(text, version);
  if (body === null || body === '') return null;
  const tail = footer(cwd, version, tag, env);
  return `${promoteHeadings(body)}\n${tail.length ? `\n---\n\n${tail.join('\n\n')}\n` : ''}`;
}

// Rename `## Unreleased` to `## <version>` and put a fresh Unreleased on top.
function cut(text, version) {
  const s = findSection(text, 'Unreleased');
  if (!s) throw new Error('CHANGELOG.md has no "## Unreleased" section');
  if (!s.lines.slice(s.start + 1, s.end).join('\n').trim()) throw new Error('"## Unreleased" is empty: nothing to release');
  if (findSection(text, version)) throw new Error(`CHANGELOG.md already has a section for ${version}`);
  const lines = s.lines.slice();
  lines.splice(s.start, 1, '## Unreleased', '', `## ${version}`);
  return lines.join('\n');
}

function defaultVersion(cwd) {
  try { return fs.readFileSync(path.join(cwd, 'VERSION'), 'utf8').trim(); } catch { /* fall through */ }
  const pkg = readJson(path.join(cwd, 'package.json'));
  return pkg && pkg.version ? pkg.version : '';
}

const HELP = `moskills release-notes — the GitHub release text, taken from CHANGELOG.md.

  release-notes [<version>] [--tag <tag>]   Print the release body for <version>
                                            (default: VERSION, then package.json).
  release-notes <version> --check           Exit 1 when the version has no section or an empty one.
  release-notes --cut <version>             Rename "## Unreleased" to "## <version>" in CHANGELOG.md.

Options: --changelog <file> (default CHANGELOG.md).
Format and the workflow that publishes the page: docs/release-notes.md.
`;

function main(argv, { cwd = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (argv.some((a) => a === '--help' || a === '-h' || a === 'help')) { stdout.write(HELP); return 0; }
  let file = 'CHANGELOG.md';
  let tag = '';
  let check = false;
  let cutVersion = '';
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--changelog') file = argv[++i];
    else if (a === '--tag') tag = argv[++i];
    else if (a === '--check') check = true;
    else if (a === '--cut') cutVersion = argv[++i];
    else if (a.startsWith('-')) { stderr.write(`release-notes: unknown option ${a}\n`); return 2; }
    else rest.push(a);
  }
  const changelog = path.resolve(cwd, file);
  let text;
  try { text = fs.readFileSync(changelog, 'utf8'); } catch {
    stderr.write(`release-notes: cannot read ${file}\n`);
    return 1;
  }
  if (cutVersion) {
    try { fs.writeFileSync(changelog, cut(text, cutVersion.replace(/^v/, ''))); } catch (e) {
      stderr.write(`release-notes: ${e.message}\n`);
      return 1;
    }
    stdout.write(`release-notes: "## Unreleased" is now "## ${cutVersion.replace(/^v/, '')}" in ${file}\n`);
    return 0;
  }
  const version = String(rest[0] || defaultVersion(cwd)).replace(/^v/, '');
  if (!version) { stderr.write('release-notes: name a version (no VERSION file or package.json version)\n'); return 1; }
  const body = releaseBody(text, version, { cwd, tag: tag || `v${version}`, env });
  if (body === null) {
    stderr.write(`release-notes: ${file} has no entries for ${version}. Add a "## ${version}" section (or run --cut ${version}) with Highlights, Added, Changed or Fixed.\n`);
    return 1;
  }
  if (check) { stdout.write(`release-notes: ${file} has entries for ${version}\n`); return 0; }
  stdout.write(body);
  return 0;
}

module.exports = { findSection, sectionBody, promoteHeadings, releaseBody, previousTag, compareVersions, cut, headingVersion, main };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
