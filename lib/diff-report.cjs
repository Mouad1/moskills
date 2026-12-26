'use strict';

const { spawnSync } = require('node:child_process');
const { RunStateEngine } = require('./run-state.cjs');
const { taskProofs, moduleStatus } = require('./run-notes.cjs');
const { selectRun } = require('./run-summary.cjs');

function git(cwd, ...args) {
  const r = spawnSync('git', ['--no-optional-locks', ...args], {
    cwd, maxBuffer: 32 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('git ' + args[0] + ' failed. Check the repository, HEAD and base ref.');
  return args[0] === 'cat-file' ? r.stdout : r.stdout.toString('utf8');
}

// Resolve literal paths once, then read blobs by object ID. A missing path
// means absent at HEAD. An unreadable object must fail the report.
function committedReader(cwd, head) {
  const blobs = new Map();
  for (const entry of git(cwd, 'ls-tree', '-rz', head, '--', '.').split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [, type, oid] = entry.slice(0, tab).split(' ');
    if (type === 'blob') blobs.set(entry.slice(tab + 1), oid);
  }
  // Path resolution and verification can request the same blob several times.
  const cache = new Map();
  let remaining = 8 * 1024 * 1024;
  return file => {
    const oid = blobs.get(file);
    if (!oid) return null;
    if (cache.has(oid)) return cache.get(oid);
    const bytes = git(cwd, 'cat-file', 'blob', oid);
    if (bytes.length <= remaining) {
      cache.set(oid, bytes);
      remaining -= bytes.length;
    }
    return bytes;
  };
}

// Compare each layer separately. A staged change can be undone on disk and
// disappear from a single diff against HEAD. Keep paths relative to the project.
function changes(cwd, base, pr) {
  if (typeof base !== 'string' || !base || base.startsWith('-')) throw new Error('Expected --base <ref>');
  const resolve = ref => git(cwd, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const head = resolve('HEAD');
  const target = base === 'HEAD' ? head : resolve(base);
  const mergeBase = git(cwd, 'merge-base', target, head).trim();
  const paths = new Map();
  function add(file, layer, removed) {
    if (!paths.has(file)) paths.set(file, { path: file, layers: [], signals: [], checks: [] });
    const row = paths.get(file);
    row.layers.push(layer);
    const gate = /(^|\/)(tests?|specs?|__tests__|\.github\/workflows|\.circleci|hooks)\/|\.(test|spec)\.|(^|\/)\.gitlab-ci\.yml$/i;
    if (gate.test(file) && removed > 0) row.signals.push('gate lines removed');
    if (/(^|\/)migrations?\/|\.sql$/i.test(file)) row.signals.push('check rollback');
    row.signals = [...new Set(row.signals)];
  }
  function diff(layer, ...refs) {
    const stats = git(cwd, 'diff', '--relative', '--no-ext-diff', '--no-textconv', '--no-renames',
      '--numstat', '-z', ...refs, '--', '.');
    for (const record of stats.split('\0')) {
      if (!record) continue;
      const [, removed, file] = /^[^\t]+\t([^\t]+)\t([\s\S]+)$/.exec(record);
      add(file, layer, Number(removed));
    }
  }
  if (mergeBase !== head) diff('branch', mergeBase, head);
  if (!pr) {
    diff('staged', '--cached', head);
    diff('unstaged');
    for (const file of git(cwd, 'ls-files', '--others', '--exclude-standard', '-z', '--', '.').split('\0')) {
      if (file) add(file, 'untracked', 0);
    }
  }
  return { target, mergeBase, head, snapshot: pr ? 'HEAD' : 'working tree', files: [...paths.keys()].sort().map(key => paths.get(key)) };
}

function diffReport(projectDir, args) {
  const { base, pr } = args;
  const id = args.id ?? args.run;
  if (pr && !base) throw new Error('--pr requires --base <ref>');
  const report = changes(projectDir, base ?? 'HEAD', pr);
  const engine = new RunStateEngine({
    projectDir, persistMigration: false,
    contentOf: pr ? committedReader(projectDir, report.head) : undefined,
  });
  if (id !== undefined && (typeof id !== 'string' || !id || /^[.]|[/\\\x00-\x1f]/.test(id))) {
    throw new Error('Expected --id <runId>');
  }
  const run = id === undefined ? selectRun(projectDir) : { ...engine.getRun(id), id };
  if (!run) return { ...report, run: null };
  const rows = taskProofs(engine, run, { includeHashes: true });
  // Rules and acceptance belong to the live run. Never give a ship verdict for a PR.
  const done = pr ? null : moduleStatus(engine, run, rows).done;
  const byPath = new Map(report.files.map(f => [f.path, f]));
  const checks = [];
  for (const row of rows) {
    for (const check of row.checks) {
      const unbound = pr && check.state === 'passed' && !check.hashedFiles.length;
      const state = unbound ? 'unbound' : check.state;
      checks.push({ task: row.task.id, id: check.id, state });
      if (state !== 'passed') continue;
      for (const file of check.hashedFiles) {
        const f = byPath.get(file);
        if (f && !f.checks.includes(check.id)) f.checks.push(check.id);
      }
    }
  }
  return { ...report, run: { id: run.id, done, checks } };
}

// Indent untrusted data as Markdown code and keep every record on one line.
function quoted(value) {
  return JSON.stringify(String(value)).replace(/[\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function markdown({ mergeBase, head, snapshot, files, run }) {
  const lines = ['## Change evidence', '', 'Merge base ' + mergeBase + ' to HEAD ' + head + '.',
    'Proof snapshot — ' + snapshot + '. A matching hash does not establish test coverage.', ''];
  if (run) {
    lines.push('    Run ' + quoted(run.id) + (run.done === null ? '' : run.done ? ' — finished' : ' — still not done'));
    for (const c of run.checks) lines.push('    ' + quoted(c.task) + ' / ' + quoted(c.id) + ' — ' + c.state);
  } else lines.push('No run found. Proof is unknown.');
  lines.push('', '### Changed paths (' + files.length + ')', '');
  for (const f of files) {
    const checks = f.checks.map(quoted).join(', ') || 'no current check hash';
    lines.push('    ' + [quoted(f.path), f.layers.join(', '), checks, ...f.signals].join(' — '));
  }
  return lines.join('\n');
}

module.exports = { diffReport, markdown };
