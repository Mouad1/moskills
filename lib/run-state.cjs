'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { commandRunner } = require('./find-shell.cjs');

// Run one check command with the platform's shell (sh -c, or cmd.exe on Windows without Git).
function runCommand(command, options) {
  const [file, args, extra] = commandRunner(command);
  return spawnSync(file, args, { ...options, ...extra });
}
const { resolveAllDependencies } = require('./dep-graph.cjs');
const { recordTraceEvent, mapRunStateEvent, redactText } = require('./trace.cjs');
const { inspectImage } = require('./image-check.cjs');

// Canonical checkId validation: prevents `./visual-task-1` and path traversal.
function assertValidCheckId(checkId) {
  if (typeof checkId !== 'string' || !checkId || checkId.startsWith('.') || checkId.length > 128 || /[/\\\u0000-\u001f\u007f]|\.\./.test(checkId)) {
    throw new Error(`Invalid checkId "${checkId}": must not be empty, start with '.', or contain path separators`);
  }
}

function commandFingerprint(command) {
  return crypto.createHash('sha256').update(String(command || ''), 'utf8').digest('hex');
}

// Reserve any `visual-*` check ID (case-insensitive) across all writers so
// neither case-insensitive filesystems nor taskless-run re-init can bypass --shot.
function isVisualCheckId(checkId) {
  return /^visual-.+/i.test(String(checkId || ''));
}

// Matches a full shell argument including single/double quoted segments,
// shell-escaped apostrophes ('a'\''b'), and backslash-escaped characters
// (including backslash-newline continuations). Backslash is excluded from
// negated classes so unmatched quotes stay O(n).
const SENSITIVE_FLAG_NAMES = '(?:token|password|passwd|pwd|secret|api[-_]?key|auth[-_]?token|access[-_]?token|private[-_]?key|client[-_]?secret)';
const SHELL_ARG_RE = "(?:(?:'[^']*'|\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"|\\\\[\\s\\S]|[^\\s'\"\\\\])+)";
const SHELL_ARG_OPT_RE = "(?:(?:'[^']*'|\"(?:\\\\[\\s\\S]|[^\"\\\\])*\"|\\\\[\\s\\S]|[^\\s'\"\\\\])*)";
// Whole-argument quoted `--flag=value` (e.g. `'--password=two words'` or `"--token=a b"`),
// including adjacent shell-escaped segments like `'--password=a'\''b c'`.
const QUOTED_CLI_FLAG_RE = new RegExp(
  `(?:'(--?${SENSITIVE_FLAG_NAMES})(=)[^']*(?:'${SHELL_ARG_OPT_RE})?|"(--?${SENSITIVE_FLAG_NAMES})(=)(?:\\\\[\\s\\S]|[^"\\\\])*(?:"${SHELL_ARG_OPT_RE})?)`,
  'gi'
);
const SENSITIVE_CLI_FLAG_RE = new RegExp(
  `(--?${SENSITIVE_FLAG_NAMES})(\\s+|=)(${SHELL_ARG_RE})`,
  'gi'
);

function redactSensitiveText(text) {
  try {
    // Redact whole-argument quoted `--flag=value` and shell-argument `--flag value`
    // BEFORE generic KV redaction so quoted spaces and `'a'\''b'` stay fully scrubbed.
    const raw = String(text == null ? '' : text);
    const step1 = raw.replace(
      QUOTED_CLI_FLAG_RE,
      (full, sqFlag, sqEq, dqFlag, dqEq) => (
        sqFlag
          ? `'${sqFlag}${sqEq}[REDACTED:cli-secret]'`
          : `"${dqFlag}${dqEq}[REDACTED:cli-secret]"`
      )
    );
    const pre = step1.replace(
      SENSITIVE_CLI_FLAG_RE,
      (full, flag, sep, val) => (
        val === '[REDACTED:cli-secret]' || val === "[REDACTED:cli-secret]'" || val === '[REDACTED:cli-secret]"'
          ? full
          : `${flag}${sep}[REDACTED:cli-secret]`
      )
    );
    return redactText(pre, 0);
  } catch {
    return '[REDACTED:unscannable output]';
  }
}

// Redact secrets across the FULL output first (including multiline PEM blocks,
// tokens, credentials in URLs, headers, KV pairs, and space-separated CLI secret
// flags), then take the tail.
function safeOutputTail(stdout, stderr, maxChars = 400) {
  const combined = `${stdout || ''}\n${stderr || ''}`.trim();
  if (!combined) return '';
  const scrubbed = redactSensitiveText(combined);
  return scrubbed.length > maxChars ? scrubbed.slice(-maxChars) : scrubbed;
}

function redactCommandText(command, maxChars = 200) {
  const scrubbed = redactSensitiveText(String(command || ''));
  return scrubbed.length > maxChars ? `${scrubbed.slice(0, maxChars)}…` : scrubbed;
}

// Repo-relative path with forward slashes, so `./price.cjs` and `price.cjs`
// are the same file and `src/price.cjs` is not.
function normalizeRepoPath(projectDir, file) {
  if (!file || typeof file !== 'string') return '';
  const abs = path.isAbsolute(file) ? path.resolve(file) : path.resolve(projectDir, file);
  let rel = path.relative(projectDir, abs);
  rel = rel.split(path.sep).join('/');
  if (rel.startsWith('./')) rel = rel.slice(2);
  return rel;
}

class RunStateEngine {
  constructor(projectDir = process.cwd()) {
    const dir = typeof projectDir === 'object' && projectDir !== null
      ? (projectDir.projectDir || projectDir.baseDir || projectDir.target || process.cwd())
      : projectDir;
    this.projectDir = path.resolve(dir || process.cwd());
    // Optional reader for the bytes to judge proof against (the git hook passes
    // the staged blobs): returns a Buffer, null for absent, undefined for disk.
    this.contentOf = typeof projectDir === 'object' && projectDir !== null && typeof projectDir.contentOf === 'function'
      ? projectDir.contentOf : null;
    this.persistMigration = projectDir?.persistMigration !== false;
    this.moskillsDir = path.join(this.projectDir, '.moskills');
    this.runsDir = path.join(this.moskillsDir, 'runs');
  }

  _expandRelevantFiles(files = [], workingDir) {
    const root = this.projectDir;
    const work = workingDir ? path.resolve(root, workingDir) : root;
    const absFiles = (files || []).map(f => path.isAbsolute(f) ? path.resolve(f) : path.resolve(work, f));
    const expandedAbs = resolveAllDependencies(absFiles, { rootDir: root });
    const relative = [];
    for (const file of [...absFiles, ...expandedAbs]) {
      const rel = path.relative(root, file);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      relative.push(rel.split(path.sep).join('/'));
    }
    return Array.from(new Set(relative));
  }

  // Working directory as stored in proof. '.' is the project root. A check that
  // ran in a subdirectory keeps that subdirectory. An absolute path from another
  // checkout becomes '.', or the subdirectory when that directory exists here.
  _relativeCwd(cwd) {
    if (cwd == null || cwd === '' || cwd === '.') return '.';
    const abs = path.isAbsolute(cwd) ? path.resolve(cwd) : path.resolve(this.projectDir, cwd);
    const rel = path.relative(this.projectDir, abs);
    if (!rel) return '.';
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
    if (!path.isAbsolute(cwd)) return '.';
    let best = '.';
    let dir = abs;
    for (let i = 0; i < 12; i++) {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      const candidate = path.relative(parent, abs).split(path.sep).join('/');
      if (candidate && !candidate.startsWith('..')) {
        const full = path.join(this.projectDir, candidate);
        let isDir = false;
        try { isDir = fs.existsSync(full) && fs.statSync(full).isDirectory(); } catch { isDir = false; }
        if (isDir && (best === '.' || candidate.length > best.length)) best = candidate;
      }
      dir = parent;
    }
    return best;
  }

  // Map a recorded path onto this project. Relative paths stay relative. An
  // absolute path from this checkout is made relative; one from another
  // checkout is made relative to the cwd stored with the proof.
  _proofRelative(recordedCwd, file) {
    if (!file || typeof file !== 'string') return '';
    if (!path.isAbsolute(file)) {
      const rel = normalizeRepoPath(this.projectDir, file);
      return !rel || rel.startsWith('..') || path.isAbsolute(rel) ? '' : rel;
    }
    const abs = path.resolve(file);
    const under = path.relative(this.projectDir, abs);
    if (under && !under.startsWith('..') && !path.isAbsolute(under)) return under.split(path.sep).join('/');
    let base = null;
    if (recordedCwd && recordedCwd !== '.') {
      base = path.isAbsolute(recordedCwd) ? path.resolve(recordedCwd) : path.resolve(this.projectDir, recordedCwd);
    }
    if (base) {
      const rel = path.relative(base, abs);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
    }
    return '';
  }

  // Project-relative path whose bytes match the recorded hash, else the file
  // that exists here under the same suffix. Never reads a path outside this
  // project as if it were the proof.
  _locateProofFile(file, recordedHash, recordedCwd) {
    if (!file || typeof file !== 'string') return '';
    const candidates = [];
    const add = (rel) => {
      if (!rel || typeof rel !== 'string') return;
      let norm = rel.split(path.sep).join('/');
      if (norm.startsWith('./')) norm = norm.slice(2);
      if (!norm || norm === '.' || norm.startsWith('../') || path.isAbsolute(norm)) return;
      if (!candidates.includes(norm)) candidates.push(norm);
    };
    add(this._proofRelative(recordedCwd, file));
    if (path.isAbsolute(file)) {
      const abs = path.resolve(file);
      let dir = path.dirname(abs);
      for (let i = 0; i < 12; i++) {
        add(path.relative(dir, abs));
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
    if (recordedHash != null) {
      const hit = candidates.filter(rel => this._hashFile(rel) === recordedHash);
      if (hit.length) return hit.sort((a, b) => b.length - a.length)[0];
    }
    const existing = candidates.filter(rel => this._hashFile(rel) !== null);
    if (existing.length) return existing.sort((a, b) => b.length - a.length)[0];
    return candidates[0] || '';
  }

  _relativizeStoredPath(file, recordedHash) {
    if (!file || typeof file !== 'string') return file;
    if (!path.isAbsolute(file)) {
      const rel = normalizeRepoPath(this.projectDir, file);
      return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : file;
    }
    if (recordedHash !== undefined && recordedHash !== null) {
      const rel = this._locateProofFile(file, recordedHash, null);
      if (rel && this._hashFile(rel) === recordedHash) return rel;
    }
    const under = this._proofRelative(null, file);
    if (under) return under;
    return this._locateProofFile(file, recordedHash === undefined ? null : recordedHash, null) || file;
  }

  _capturedProof(workingDir, files) {
    const relevantFiles = this._expandRelevantFiles(files, workingDir);
    return {
      cwd: this._relativeCwd(workingDir),
      relevantFiles,
      fileHashes: this._hashFiles(relevantFiles)
    };
  }

  // Compare recorded hashes to files in THIS project. Absolute paths from the
  // checkout that recorded the proof are rewritten when every hash still matches.
  _judgeEvidence(evidence) {
    const recorded = evidence.fileHashes || {};
    const changedFiles = [];
    const fileHashes = {};
    const currentHashes = {};
    let stale = false;
    for (const [file, recordedHash] of Object.entries(recorded)) {
      const rel = this._locateProofFile(file, recordedHash, evidence.cwd);
      const current = rel ? this._hashFile(rel) : null;
      currentHashes[rel || file] = current;
      if (current !== recordedHash) {
        stale = true;
        changedFiles.push(rel || file);
      }
      if (rel) fileHashes[rel] = recordedHash;
    }
    const relevant = [];
    for (const file of evidence.relevantFiles || []) {
      const known = Object.prototype.hasOwnProperty.call(recorded, file) ? recorded[file] : null;
      const rel = this._locateProofFile(file, known, evidence.cwd);
      if (rel) relevant.push(rel);
    }
    for (const key of Object.keys(fileHashes)) relevant.push(key);
    const hasAbsolute = path.isAbsolute(String(evidence.cwd || ''))
      || Object.keys(recorded).some(file => path.isAbsolute(file))
      || (evidence.relevantFiles || []).some(file => path.isAbsolute(file));
    return {
      stale,
      changedFiles,
      currentHashes,
      migrate: hasAbsolute && !stale,
      cwd: this._relativeCwd(evidence.cwd),
      fileHashes,
      relevantFiles: Array.from(new Set(relevant))
    };
  }

  _getRunDir(runId) {
    return path.join(this.runsDir, runId);
  }

  // A scope is hashed file by file, so a folder cannot be in it. A path that
  // does not exist yet is fine: the task may create that file.
  _refuseFolders(files = []) {
    for (const f of files) {
      const fullPath = path.isAbsolute(f) ? f : path.join(this.projectDir, f);
      let isDir = false;
      try { isDir = fs.statSync(fullPath).isDirectory(); } catch { isDir = false; }
      if (isDir) throw new Error(`${f} is a folder, and a scope takes files only. List the files of that folder, with a comma between them.`);
    }
  }

  _hashFile(filePath) {
    let content = this.contentOf ? this.contentOf(filePath) : undefined;
    if (content === undefined) {
      const fullPath = path.isAbsolute(filePath) ? filePath : path.join(this.projectDir, filePath);
      this._refuseFolders([filePath]);
      content = fs.existsSync(fullPath) ? fs.readFileSync(fullPath) : null;
    }
    if (content === null) return null;
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  _hashFiles(fileList = []) {
    const hashes = {};
    for (const f of fileList) {
      hashes[f] = this._hashFile(f);
    }
    return hashes;
  }

  _atomicWriteJson(filePath, data) {
    const tmpPath = `${filePath}.tmp.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  _appendEvent(runId, eventType, data = {}, actor = 'coordinator') {
    const runDir = this._getRunDir(runId);
    fs.mkdirSync(runDir, { recursive: true });
    const eventFile = path.join(runDir, 'events.ndjson');
    const event = {
      timestamp: new Date().toISOString(),
      type: eventType,
      actor,
      data
    };
    fs.appendFileSync(eventFile, JSON.stringify(event) + '\n', 'utf8');
    try {
      let runMeta = null;
      try { runMeta = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8')); } catch {}
      recordTraceEvent(this.projectDir, mapRunStateEvent(runId, event, runMeta, this.projectDir));
    } catch {
      // Trace mirror is strictly fail-open.
    }
    return event;
  }

  withLock(runId, fn) {
    const runDir = this._getRunDir(runId);
    fs.mkdirSync(runDir, { recursive: true });
    const lockFile = path.join(runDir, 'run.lock');
    let fd = null;
    try {
      fd = fs.openSync(lockFile, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, time: new Date().toISOString() }));
    } catch (err) {
      if (err.code === 'EEXIST') {
        throw new Error(`Conflict: lock already held for run ${runId}`);
      }
      throw err;
    }

    try {
      return fn();
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch {}
        try { fs.unlinkSync(lockFile); } catch {}
      }
    }
  }

  initRun({ runId, goal, scope = [], brief = '', tasks = [], after = null, rules = [] }) {
    const id = runId || ('run-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6));
    this._refuseFolders(scope);
    return this.withLock(id, () => {
      const runDir = this._getRunDir(id);
      fs.mkdirSync(path.join(runDir, 'evidence'), { recursive: true });

      const runData = {
        id,
        runId: id,
        goal,
        scope,
        ...(after ? { after } : {}),
        ...(rules.length ? { rules } : {}),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        tasks: tasks.map(t => ({
          id: t.id,
          title: t.title,
          prerequisites: t.prerequisites || [],
          status: 'unfinished',
          stale: false,
          lease: null,
          requiredCheckIds: t.requiredCheckIds || [],
          rules: t.rules || [],
          reviewBudget: typeof t.reviewBudget === 'number' ? t.reviewBudget : 2,
          reviewCycles: 0,
          reviews: []
        })),
        humanAcceptance: {
          status: 'pending',
          acceptedBy: null,
          acceptedAt: null,
          notes: null,
          scopedHashes: null
        }
      };

      if (brief) {
        fs.writeFileSync(path.join(runDir, 'brief.md'), brief, 'utf8');
      }

      this._atomicWriteJson(path.join(runDir, 'run.json'), runData);
      this._appendEvent(id, 'RUN_INITIALIZED', { goal, scope, taskCount: tasks.length });

      return runData;
    });
  }

  // Link business rule IDs (docs/rules.md) to the task whose proof proves them.
  linkRules({ runId, taskId, rules = [] }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = (run.tasks || []).find(t => t.id === taskId);
      if (!task) throw new Error(`Task ${taskId} not found in run ${runId}`);
      task.rules = Array.from(new Set([...(task.rules || []), ...rules]));
      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);
      this._appendEvent(runId, 'RULES_LINKED', { taskId, rules });
      return task;
    });
  }

  // Give one task its own files. A check wrapped for the task then hashes only
  // these, so another task's edit leaves its proof current. A finished task
  // reopens: its proof was taken over other files. A file new to the run joins
  // the run scope, and an accepted result goes back to pending.
  setTaskScope({ runId, taskId, files = [] }) {
    if (!files.length) throw new Error('setTaskScope needs at least one file');
    this._refuseFolders(files);
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = (run.tasks || []).find(t => t.id === taskId);
      if (!task) throw new Error(`Task ${taskId} not found in run ${runId}`);
      const now = new Date().toISOString();
      task.scope = Array.from(new Set(files));
      const reopened = task.status === 'finished';
      if (reopened) { task.status = 'unfinished'; task.stale = true; }
      const runScope = run.scope || [];
      const added = task.scope.filter(f => !runScope.includes(f));
      run.scope = [...runScope, ...added];
      const acceptanceReset = added.length > 0 && !!run.humanAcceptance && run.humanAcceptance.status === 'accepted';
      if (acceptanceReset) { run.humanAcceptance.status = 'pending'; run.humanAcceptance.invalidatedAt = now; }
      run.updatedAt = now;
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);
      this._appendEvent(runId, 'TASK_SCOPE_SET', { taskId, files: task.scope, reopened, addedToRun: added });
      if (acceptanceReset) this._appendEvent(runId, 'HUMAN_ACCEPTANCE_INVALIDATED', { reason: 'run scope grew' });
      return { task, reopened, addedToRun: added, acceptanceReset };
    });
  }

  getRun(runId) {
    const runFile = path.join(this._getRunDir(runId), 'run.json');
    if (!fs.existsSync(runFile)) {
      throw new Error(`Run ${runId} not found`);
    }
    return JSON.parse(fs.readFileSync(runFile, 'utf8'));
  }

  updateRun(runId, updater, actor = 'coordinator') {
    return this.withLock(runId, () => {
      const current = this.getRun(runId);
      const updated = updater(current) || current;
      updated.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), updated);
      this._appendEvent(runId, 'RUN_UPDATED', { updatedKeys: Object.keys(updated) }, actor);
      return updated;
    });
  }

  executeCheck({ runId, checkId, command, cwd, relevantFiles = [], env = {} }) {
    assertValidCheckId(checkId);
    return this.withLock(runId, () => {
      if (isVisualCheckId(checkId)) {
        throw new Error(`Check ID "${checkId}" is reserved for visual proof; use run-state ingest-evidence --check ${checkId.toLowerCase()} --source screenshot --files <ui-files> --shot <screenshot.png>`);
      }
      const workingDir = cwd ? path.resolve(cwd) : this.projectDir;
      const startTime = Date.now();

      const res = runCommand(command, {
        cwd: workingDir,
        env: { ...process.env, ...env },
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024
      });

      const durationMs = Date.now() - startTime;
      const proof = this._capturedProof(workingDir, relevantFiles);

      const evidenceDir = path.join(this._getRunDir(runId), 'evidence');
      fs.mkdirSync(evidenceDir, { recursive: true });
      const evPath = path.join(evidenceDir, `${checkId}.json`);
      let prev = null;
      if (fs.existsSync(evPath)) {
        try { prev = JSON.parse(fs.readFileSync(evPath, 'utf8')); } catch { prev = null; }
      }

      const evidence = {
        checkId,
        runId,
        command,
        cwd: proof.cwd,
        relevantFiles: proof.relevantFiles,
        fileHashes: proof.fileHashes,
        exitCode: res.status !== null ? res.status : 1,
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        executedAt: new Date().toISOString(),
        durationMs
      };
      const cmdHash = commandFingerprint(command);
      if (prev && prev.red && (prev.red.commandHash === cmdHash || (!prev.red.commandHash && prev.red.command === command))) {
        evidence.red = prev.red;
      }

      this._atomicWriteJson(evPath, evidence);

      this._appendEvent(runId, 'CHECK_EXECUTED', {
        checkId,
        exitCode: evidence.exitCode,
        durationMs
      });

      return evidence;
    });
  }

  wrapCheck({ runId, checkId, command, cwd, relevantFiles = [], env = {}, streamOutput = false, taskId = null, autoComplete = false }) {
    assertValidCheckId(checkId);
    const workingDir = cwd ? path.resolve(cwd) : this.projectDir;
    const run = this.getRun(runId);
    if (isVisualCheckId(checkId)) {
      throw new Error(`Check ID "${checkId}" is reserved for visual proof; use run-state ingest-evidence --check ${checkId.toLowerCase()} --source screenshot --files <ui-files> --shot <screenshot.png>`);
    }

    let filesToHash = relevantFiles;
    if ((!filesToHash || filesToHash.length === 0) && taskId) {
      const task = (run.tasks || []).find(t => t.id === taskId);
      if (task && task.scope && task.scope.length > 0) {
        filesToHash = task.scope;
      } else if (run.scope && run.scope.length > 0) {
        filesToHash = run.scope;
      }
    }

    const startTime = Date.now();
    const res = runCommand(command, {
      cwd: workingDir,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      maxBuffer: 10 * 1024 * 1024
    });
    const durationMs = Date.now() - startTime;

    if (streamOutput) {
      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);
    }

    const proof = this._capturedProof(workingDir, filesToHash);
    const exitCode = res.status !== null ? res.status : 1;

    const evidence = {
      checkId,
      runId,
      taskId: taskId || null,
      wrapped: true,
      command,
      cwd: proof.cwd,
      relevantFiles: proof.relevantFiles,
      fileHashes: proof.fileHashes,
      exitCode,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      executedAt: new Date().toISOString(),
      durationMs
    };

    this.withLock(runId, () => {
      const evidenceDir = path.join(this._getRunDir(runId), 'evidence');
      fs.mkdirSync(evidenceDir, { recursive: true });
      const evPath = path.join(evidenceDir, `${checkId}.json`);
      let prev = null;
      if (fs.existsSync(evPath)) {
        try { prev = JSON.parse(fs.readFileSync(evPath, 'utf8')); } catch { prev = null; }
      }

      const cmdHash = commandFingerprint(command);
      const realFailure = res.status !== null && !res.error && exitCode > 0 && exitCode < 126;
      const sameTask = (a, b) => (a || null) === (b || null);
      if (realFailure) {
        evidence.red = {
          exitCode,
          at: evidence.executedAt,
          taskId: taskId || null,
          commandHash: cmdHash,
          command: redactCommandText(command, 200),
          fileHashes: evidence.fileHashes,
          outputTail: safeOutputTail(evidence.stdout, evidence.stderr),
        };
      } else if (
        prev && prev.red &&
        sameTask(prev.red.taskId, taskId) &&
        (prev.red.commandHash === cmdHash || (!prev.red.commandHash && prev.red.command === command))
      ) {
        // Carry genuine earlier red proof across passing runs and intervening 126/127/spawn errors for the same task and command.
        evidence.red = prev.red;
      }

      this._atomicWriteJson(evPath, evidence);

      this._appendEvent(runId, 'CHECK_WRAPPED', {
        checkId,
        taskId: taskId || null,
        exitCode,
        durationMs
      });

      // A re-wrap that fails replaces "finished" in the run itself. Reads such
      // as rules and context still do not write this file.
      if (exitCode !== 0 && taskId) {
        const current = this.getRun(runId);
        const task = (current.tasks || []).find(t => t.id === taskId);
        if (task && (task.status === 'finished' || task.status === 'failing' || task.stale)) {
          task.status = 'failing';
          task.stale = false;
          current.updatedAt = new Date().toISOString();
          this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), current);
          this._appendEvent(runId, 'TASK_FAILED', { taskId, checkId, exitCode });
        }
      }
    });

    let taskCompleted = false;
    let completedTask = null;
    const targetTaskId = taskId || (typeof autoComplete === 'string' ? autoComplete : null);
    const shouldComplete = Boolean(autoComplete);
    if (shouldComplete && targetTaskId && exitCode === 0) {
      try {
        completedTask = this.completeTask({
          runId,
          taskId: targetTaskId,
          requiredCheckIds: [checkId]
        });
        taskCompleted = true;
      } catch (err) {
        taskCompleted = false;
      }
    }

    return {
      evidence,
      exitCode,
      durationMs,
      taskCompleted,
      completedTask
    };
  }

  recordExternalEvidence({ runId, checkId, source = 'external', status = 'passed', exitCode, output = '', metadata = {}, relevantFiles = [], shots = [], blankOk = null }) {
    if (!checkId) {
      throw new Error('checkId is required to record external evidence');
    }
    assertValidCheckId(checkId);
    if (status !== 'passed' && status !== 'failed') {
      throw new Error(`Invalid status "${status}": must be "passed" or "failed"`);
    }
    if (exitCode !== undefined && (!Number.isInteger(exitCode) || Number.isNaN(exitCode))) {
      throw new Error(`Invalid exitCode "${exitCode}": must be an integer`);
    }
    const code = exitCode !== undefined
      ? exitCode
      : (status === 'passed' ? 0 : 1);
    if ((status === 'failed' && code === 0) || (status === 'passed' && code !== 0)) {
      throw new Error(`Contradictory status "${status}" and exitCode ${code}`);
    }
    const finalStatus = status === 'passed' && code === 0 ? 'passed' : 'failed';

    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const workingDir = this.projectDir;
      let filesToHash = relevantFiles;
      if (!filesToHash || filesToHash.length === 0) {
        filesToHash = run.scope || [];
      }

      const proof = this._capturedProof(workingDir, filesToHash);

      const isVisual = isVisualCheckId(checkId);
      const visualMatch = /^visual-(.+)$/i.exec(checkId);
      const visualTask = visualMatch ? (run.tasks || []).find(t => String(t.id || '').toLowerCase() === visualMatch[1].toLowerCase()) : null;
      if (isVisual && (!checkId.startsWith('visual-') || (visualTask && checkId !== `visual-${visualTask.id}`))) {
        const canonical = visualTask ? `visual-${visualTask.id}` : `visual-${checkId.slice('visual-'.length)}`;
        throw new Error(`Check ID "${checkId}" collides with reserved visual proof ID "${canonical}"; use the exact casing "${canonical}"`);
      }
      const shotList = Array.isArray(shots) ? shots.filter(Boolean) : [];
      if (finalStatus === 'passed' && isVisual && shotList.length === 0) {
        throw new Error(`Visual proof for ${checkId} requires at least one screenshot via --shot <path.png>`);
      }

      const finalMetadata = { ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}) };
      if (shotList.length > 0) {
        let minMtimeMs = null;
        if (finalStatus === 'passed') {
          const uiFiles = Array.from(new Set([
            ...((visualTask && visualTask.visual && visualTask.visual.files) || []),
            ...(proof.relevantFiles || []),
          ]));
          for (const relFile of uiFiles) {
            try {
              const st = fs.statSync(path.resolve(workingDir, relFile));
              if (st.isFile() && (minMtimeMs === null || st.mtimeMs > minMtimeMs)) minMtimeMs = st.mtimeMs;
            } catch { /* ignore absent file */ }
          }
        }
        const inspectedShots = [];
        for (const shot of shotList) {
          const absShot = path.isAbsolute(shot) ? path.resolve(shot) : path.resolve(workingDir, shot);
          // For failing evidence, still enforce structural/bomb checks, but allow blank/older failure screenshots.
          const info = inspectImage(absShot, finalStatus === 'failed'
            ? { allowBlank: true, minMtimeMs: null }
            : { blankOkReason: blankOk, minMtimeMs });
          if (!info.ok) {
            throw new Error(`Invalid screenshot "${shot}": ${info.problems.join('; ')}`);
          }
          inspectedShots.push({
            path: normalizeRepoPath(this.projectDir, absShot) || shot,
            sha256: info.sha256,
            type: info.type,
            width: info.width,
            height: info.height,
            dominantShare: info.dominantShare !== undefined ? Number(info.dominantShare.toFixed(4)) : null,
            blankCheck: info.blankCheck,
            ...(info.blankOkReason ? { blankOkReason: info.blankOkReason } : {}),
          });
        }
        finalMetadata.shots = inspectedShots;
      }

      const evidence = {
        checkId,
        runId,
        command: `[external:${source}]`,
        cwd: proof.cwd,
        source,
        external: true,
        status: finalStatus,
        exitCode: code,
        stdout: output || '',
        stderr: '',
        metadata: finalMetadata,
        relevantFiles: proof.relevantFiles,
        fileHashes: proof.fileHashes,
        executedAt: new Date().toISOString()
      };

      const evidenceDir = path.join(this._getRunDir(runId), 'evidence');
      fs.mkdirSync(evidenceDir, { recursive: true });
      this._atomicWriteJson(path.join(evidenceDir, `${checkId}.json`), evidence);

      this._appendEvent(runId, 'EXTERNAL_EVIDENCE_RECORDED', {
        checkId,
        source,
        status: evidence.status,
        exitCode: code,
        metadata: finalMetadata
      }, source);

      return evidence;
    });
  }

  verifyEvidence({ runId, checkId }) {
    const evidencePath = path.join(this._getRunDir(runId), 'evidence', `${checkId}.json`);
    if (!fs.existsSync(evidencePath)) {
      return { valid: false, missing: true, stale: false };
    }

    let evidence = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    if (evidence.checkId && evidence.checkId !== checkId) {
      return { valid: false, missing: true, stale: false };
    }
    const judged = this._judgeEvidence(evidence);
    // Rewrite absolute paths only when the bytes still match, so a moved or
    // copied project keeps this proof instead of looking recorded elsewhere.
    if (judged.migrate) {
      evidence = {
        ...evidence,
        cwd: judged.cwd,
        relevantFiles: judged.relevantFiles,
        fileHashes: judged.fileHashes
      };
      if (this.persistMigration) {
        try { this._atomicWriteJson(evidencePath, evidence); } catch { /* the read is still portable */ }
      }
    }
    if (evidence.exitCode !== 0 || evidence.status === 'failed') {
      return { valid: false, failed: true, stale: false, evidence };
    }

    return {
      valid: !judged.stale,
      stale: judged.stale,
      failed: false,
      reason: judged.stale ? 'dependency_changed' : null,
      changedFiles: judged.changedFiles,
      currentHashes: judged.currentHashes,
      recordedHashes: evidence.fileHashes,
      evidence
    };
  }

  getImpactedTasks(runId, changedFiles = []) {
    const run = this.getRun(runId);
    const evidenceDir = path.join(this._getRunDir(runId), 'evidence');
    const normalizedChanged = (changedFiles || [])
      .map(f => normalizeRepoPath(this.projectDir, f))
      .filter(f => f && !f.startsWith('..'));

    const impactedCheckIds = new Set();
    const impactedTaskIds = new Set();

    if (fs.existsSync(evidenceDir)) {
      const files = fs.readdirSync(evidenceDir).filter(f => f.endsWith('.json'));
      for (const file of files) {
        try {
          const ev = JSON.parse(fs.readFileSync(path.join(evidenceDir, file), 'utf8'));
          const checkFiles = Object.keys(ev.fileHashes || {});
          const hasOverlap = checkFiles.some(cf => {
            const direct = normalizeRepoPath(this.projectDir, cf);
            const usable = direct && !direct.startsWith('..')
              ? direct
              : this._locateProofFile(cf, ev.fileHashes[cf], ev.cwd);
            return usable && normalizedChanged.includes(usable);
          });
          if (hasOverlap) {
            impactedCheckIds.add(ev.checkId || file.replace('.json', ''));
          }
        } catch {}
      }
    }

    for (const task of run.tasks || []) {
      const required = task.requiredCheckIds || [];
      if (required.some(cid => impactedCheckIds.has(cid))) {
        impactedTaskIds.add(task.id);
      }
      // A file in scope with no recorded check is still impacted: the commit
      // gate treats that as missing proof.
      const scope = (task.scope && task.scope.length) ? task.scope : (run.scope || []);
      const coversChange = scope.some(sf => {
        const n = this._relativizeStoredPath(sf, null);
        return n && !String(n).startsWith('..') && normalizedChanged.includes(n);
      });
      if (coversChange) impactedTaskIds.add(task.id);
    }

    return {
      runId,
      changedFiles: normalizedChanged,
      impactedCheckIds: Array.from(impactedCheckIds),
      impactedTaskIds: Array.from(impactedTaskIds)
    };
  }

  completeTask({ runId, taskId, requiredCheckIds = [] }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = run.tasks.find(t => t.id === taskId);
      if (!task) throw new Error(`Task ${taskId} not found`);

      if (requiredCheckIds.length === 0) {
        throw new Error(`Cannot complete task ${taskId}: missing required evidence checks`);
      }

      for (const checkId of requiredCheckIds) {
        const verify = this.verifyEvidence({ runId, checkId });
        if (verify.missing) {
          throw new Error(`Cannot complete task ${taskId}: missing required evidence for ${checkId}`);
        }
        if (verify.failed || verify.evidence.exitCode !== 0) {
          throw new Error(`Cannot complete task ${taskId}: check did not pass for ${checkId}`);
        }
        if (verify.stale) {
          throw new Error(`Cannot complete task ${taskId}: evidence is stale for ${checkId}`);
        }
      }

      task.status = 'finished';
      task.stale = false;
      task.requiredCheckIds = requiredCheckIds;
      task.finishedAt = new Date().toISOString();
      task.lease = null;

      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);
      this._appendEvent(runId, 'TASK_COMPLETED', { taskId, requiredCheckIds });

      return task;
    });
  }

  _assignTaskLeaseUnlocked(run, runId, taskId, agentId, ttlMs) {
    if (!taskId || !agentId) {
      throw new Error('taskId and agentId are required to acquire a lease');
    }
    const task = run.tasks.find(t => t.id === taskId);
    if (!task) {
      throw new Error(`Task ${taskId} not found in run ${runId}`);
    }
    if (task.status === 'finished') {
      throw new Error(`Cannot acquire lease: Task ${taskId} is already finished`);
    }

    const now = Date.now();
    const existingLease = task.lease;
    let isReclaim = false;

    if (existingLease && new Date(existingLease.expiresAt).getTime() > now) {
      if (existingLease.agentId !== agentId) {
        throw new Error(`Conflict: Task ${taskId} is currently leased by agent ${existingLease.agentId} until ${existingLease.expiresAt}`);
      }
    } else if (existingLease) {
      isReclaim = true;
    }

    const leaseId = crypto.randomUUID();
    const acquiredAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();

    const lease = {
      leaseId,
      agentId,
      acquiredAt,
      expiresAt,
      ttlMs
    };

    task.lease = lease;
    run.updatedAt = new Date().toISOString();
    this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);

    this._appendEvent(runId, isReclaim ? 'TASK_LEASE_RECLAIMED' : 'TASK_LEASE_ACQUIRED', {
      taskId,
      leaseId,
      agentId,
      expiresAt,
      ttlMs
    }, agentId);

    return lease;
  }

  acquireTaskLease({ runId, taskId, agentId, ttlMs = 30000 }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      return this._assignTaskLeaseUnlocked(run, runId, taskId, agentId, ttlMs);
    });
  }

  _getParallelReadyTasksFromRun(run) {
    const now = Date.now();
    const finishedIds = new Set(run.tasks.filter(t => t.status === 'finished').map(t => t.id));

    return run.tasks.filter(task => {
      if (task.status === 'finished') return false;
      const prereqs = task.prerequisites || [];
      const prereqsMet = prereqs.every(pre => finishedIds.has(pre));
      if (!prereqsMet) return false;

      if (!task.lease) return true;
      const leaseExpiry = new Date(task.lease.expiresAt).getTime();
      return leaseExpiry <= now;
    });
  }

  getParallelReadyTasks({ runId }) {
    const run = this.getRun(runId);
    return this._getParallelReadyTasksFromRun(run);
  }

  claimNextReadyTask({ runId, agentId, ttlMs = 30000, taskId = null }) {
    if (!agentId) {
      throw new Error('agentId is required to claim a task');
    }
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const readyTasks = this._getParallelReadyTasksFromRun(run);
      if (readyTasks.length === 0) {
        return null;
      }

      let targetTask = null;
      if (taskId) {
        targetTask = readyTasks.find(t => t.id === taskId);
        if (!targetTask) return null;
      } else {
        targetTask = readyTasks[0];
      }

      const lease = this._assignTaskLeaseUnlocked(run, runId, targetTask.id, agentId, ttlMs);
      const claimedTask = run.tasks.find(t => t.id === targetTask.id);

      this._appendEvent(runId, 'TASK_CLAIMED', {
        taskId: targetTask.id,
        agentId,
        leaseId: lease.leaseId,
        expiresAt: lease.expiresAt,
        ttlMs
      }, agentId);

      return {
        task: claimedTask,
        lease
      };
    });
  }

  renewTaskLease({ runId, taskId, agentId, leaseId, ttlMs = 30000 }) {
    if (!taskId || !agentId || !leaseId) {
      throw new Error('taskId, agentId, and leaseId are required to renew a lease');
    }
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = run.tasks.find(t => t.id === taskId);
      if (!task) {
        throw new Error(`Task ${taskId} not found in run ${runId}`);
      }
      if (!task.lease) {
        throw new Error(`Task ${taskId} has no active lease to renew`);
      }
      if (task.lease.leaseId !== leaseId || task.lease.agentId !== agentId) {
        throw new Error(`Lease mismatch for task ${taskId}: active lease ${task.lease.leaseId} belongs to ${task.lease.agentId}`);
      }

      const now = Date.now();
      task.lease.expiresAt = new Date(now + ttlMs).toISOString();
      task.lease.ttlMs = ttlMs;
      task.lease.renewedAt = new Date(now).toISOString();

      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);

      this._appendEvent(runId, 'TASK_LEASE_RENEWED', {
        taskId,
        leaseId,
        agentId,
        expiresAt: task.lease.expiresAt,
        ttlMs
      }, agentId);

      return task.lease;
    });
  }

  releaseTaskLease({ runId, taskId, agentId, leaseId }) {
    if (!taskId || !agentId || !leaseId) {
      throw new Error('taskId, agentId, and leaseId are required to release a lease');
    }
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = run.tasks.find(t => t.id === taskId);
      if (!task) {
        throw new Error(`Task ${taskId} not found in run ${runId}`);
      }
      if (!task.lease) {
        return { released: true, taskId, agentId, leaseId, message: 'No active lease' };
      }
      if (task.lease.leaseId !== leaseId || task.lease.agentId !== agentId) {
        throw new Error(`Cannot release lease: active lease ${task.lease.leaseId} belongs to ${task.lease.agentId}`);
      }

      task.lease = null;
      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);

      this._appendEvent(runId, 'TASK_LEASE_RELEASED', {
        taskId,
        leaseId,
        agentId
      }, agentId);

      return { released: true, taskId, agentId, leaseId };
    });
  }

  recordReview({ runId, taskId, reviewer = 'challenger', passed = false, findings = [], blocking = false, suggestions = [] }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = run.tasks.find(t => t.id === taskId);
      if (!task) throw new Error(`Task ${taskId} not found`);

      const budget = task.reviewBudget !== undefined ? task.reviewBudget : 2;
      const currentCycles = task.reviewCycles || 0;

      if (currentCycles >= budget) {
        throw new Error(`Review budget exhausted for task ${taskId} (${currentCycles}/${budget} cycles used). Requires human budget grant.`);
      }

      task.reviewCycles = currentCycles + 1;
      const cycle = task.reviewCycles;
      const remainingBudget = Math.max(0, budget - cycle);

      let status = task.status;
      if (passed) {
        if (status === 'needs_fix' || status === 'blocked_review_exhausted') {
          status = 'unfinished';
        }
      } else {
        if (remainingBudget > 0) {
          status = 'needs_fix';
        } else {
          status = 'blocked_review_exhausted';
        }
      }
      task.status = status;

      const reviewEvidence = {
        reviewId: `review-${taskId}-${cycle}`,
        taskId,
        runId,
        reviewer,
        cycle,
        remainingBudget,
        passed,
        findings,
        blocking,
        suggestions,
        status,
        reviewedAt: new Date().toISOString()
      };

      task.reviews = task.reviews || [];
      task.reviews.push(reviewEvidence);

      const evidenceDir = path.join(this._getRunDir(runId), 'evidence');
      fs.mkdirSync(evidenceDir, { recursive: true });
      this._atomicWriteJson(path.join(evidenceDir, `review-${taskId}-${cycle}.json`), reviewEvidence);

      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);

      this._appendEvent(runId, 'CHALLENGER_REVIEW_RECORDED', {
        taskId,
        cycle,
        passed,
        remainingBudget,
        status,
        findingCount: findings.length
      }, reviewer);

      return reviewEvidence;
    });
  }

  dispatchChallengerReview({ runId, taskId, command, evaluatorFn, cwd, reviewer = 'challenger', blocking = true, suggestions = [] }) {
    const run = this.getRun(runId);
    const task = run.tasks.find(t => t.id === taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);

    let passed = false;
    let findings = [];
    let stdout = '';
    let stderr = '';
    let exitCode = 1;
    let durationMs = 0;

    if (command) {
      const workingDir = cwd ? path.resolve(cwd) : this.projectDir;
      const startTime = Date.now();
      const res = runCommand(command, {
        cwd: workingDir,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024
      });
      durationMs = Date.now() - startTime;
      stdout = res.stdout || '';
      stderr = res.stderr || '';
      exitCode = res.status !== null ? res.status : 1;
      passed = exitCode === 0;
      if (!passed) {
        findings = [stderr.trim() || stdout.trim() || `Command failed with exit code ${exitCode}`];
      }
    } else if (typeof evaluatorFn === 'function') {
      const startTime = Date.now();
      const evalRes = evaluatorFn(task, run);
      durationMs = Date.now() - startTime;
      passed = !!evalRes.passed;
      findings = evalRes.findings || (passed ? [] : ['Evaluator reported failure']);
      stdout = evalRes.stdout || '';
      stderr = evalRes.stderr || '';
      exitCode = passed ? 0 : 1;
    } else {
      throw new Error('dispatchChallengerReview requires either command or evaluatorFn');
    }

    const reviewEvidence = this.recordReview({
      runId,
      taskId,
      reviewer,
      passed,
      findings,
      blocking,
      suggestions
    });

    // Enrich review evidence artifact with execution details
    reviewEvidence.command = command || 'evaluatorFn';
    reviewEvidence.exitCode = exitCode;
    reviewEvidence.stdout = stdout;
    reviewEvidence.stderr = stderr;
    reviewEvidence.durationMs = durationMs;

    const evidenceDir = path.join(this._getRunDir(runId), 'evidence');
    this._atomicWriteJson(path.join(evidenceDir, `${reviewEvidence.reviewId}.json`), reviewEvidence);

    this._appendEvent(runId, 'CHALLENGER_DISPATCHED', {
      taskId,
      reviewer,
      command: command || 'evaluatorFn',
      exitCode,
      passed,
      cycle: reviewEvidence.cycle,
      remainingBudget: reviewEvidence.remainingBudget,
      status: reviewEvidence.status,
      durationMs
    }, reviewer);

    return {
      dispatchId: `dispatch-${taskId}-${reviewEvidence.cycle}`,
      taskId,
      reviewer,
      command: command || 'evaluatorFn',
      exitCode,
      stdout,
      stderr,
      durationMs,
      passed,
      findings,
      status: reviewEvidence.status,
      cycle: reviewEvidence.cycle,
      remainingBudget: reviewEvidence.remainingBudget,
      reviewEvidence
    };
  }


  grantReviewBudget({ runId, taskId, additionalCycles = 1, grantedBy = 'user' }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const task = run.tasks.find(t => t.id === taskId);
      if (!task) throw new Error(`Task ${taskId} not found`);

      task.reviewBudget = (task.reviewBudget !== undefined ? task.reviewBudget : 2) + additionalCycles;
      if (task.status === 'blocked_review_exhausted') {
        task.status = 'needs_fix';
      }

      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);

      this._appendEvent(runId, 'REVIEW_BUDGET_GRANTED', {
        taskId,
        additionalCycles,
        newBudget: task.reviewBudget,
        status: task.status
      }, grantedBy);

      return task;
    });
  }

  resumeRun(runId) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);

      // Check evidence staleness for all tasks that have required checks
      for (const task of run.tasks) {
        if (task.status === 'finished' && task.requiredCheckIds && task.requiredCheckIds.length > 0) {
          for (const checkId of task.requiredCheckIds) {
            const verify = this.verifyEvidence({ runId, checkId });
            if (verify.stale || verify.missing) {
              task.status = 'unfinished';
              task.stale = true;
              this._appendEvent(runId, 'TASK_INVALIDATED', { taskId: task.id, checkId, reason: 'stale evidence' });
              break;
            }
          }
        }
      }

      this.verifyHumanAcceptance({ runId, run });

      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);

      const finishedTasks = run.tasks.filter(t => t.status === 'finished');
      const unfinishedTasks = run.tasks.filter(t => t.status !== 'finished');

      const finishedIds = new Set(finishedTasks.map(t => t.id));
      const nextReadyTask = unfinishedTasks.find(t =>
        (t.prerequisites || []).every(pre => finishedIds.has(pre))
      ) || null;

      this._appendEvent(runId, 'RUN_RESUMED', {
        finishedCount: finishedTasks.length,
        unfinishedCount: unfinishedTasks.length,
        nextReadyTaskId: nextReadyTask ? nextReadyTask.id : null
      });

      return {
        runId,
        goal: run.goal,
        tasks: run.tasks,
        finishedTasks,
        unfinishedTasks,
        nextReadyTask,
        humanAcceptance: run.humanAcceptance
      };
    });
  }

  // Files a human must look at: the run's scope plus every UI file a task flagged.
  _acceptanceFiles(run) {
    const visual = (run.tasks || []).flatMap(t => (t.visual && t.visual.files) || []);
    return Array.from(new Set([...(run.scope || []), ...visual]));
  }

  // Flag a task as changing the UI: `done` then needs visual proof (check
  // visual-<taskId>) covering these files, or acceptance recorded after them.
  // Without taskId: the leased task, else the first unfinished, else the last.
  requireVisual({ runId, taskId = null, files = [] }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const tasks = run.tasks || [];
      const now = Date.now();
      const task = taskId ? tasks.find(t => t.id === taskId)
        : tasks.find(t => t.status !== 'finished' && t.lease && Date.parse(t.lease.expiresAt) > now)
          || tasks.find(t => t.status !== 'finished') || tasks[tasks.length - 1];
      if (!task) throw new Error(taskId ? `Task ${taskId} not found` : `Run ${runId} has no tasks`);
      const rel = files.map(f => normalizeRepoPath(this.projectDir, f)).filter(Boolean);
      const had = (task.visual ? task.visual.files : []).map(f => String(f).replace(/\\/g, '/'));
      const added = rel.filter(f => !had.includes(f));
      if (task.visual && !added.length) return { taskId: task.id, files: had, added, changed: false };
      task.visual = { required: true, files: [...had, ...added], flaggedAt: (task.visual && task.visual.flaggedAt) || new Date().toISOString() };
      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);
      this._appendEvent(runId, 'VISUAL_PROOF_REQUIRED', { taskId: task.id, files: added });
      return { taskId: task.id, files: task.visual.files, added, changed: true };
    });
  }

  recordHumanAcceptance({ runId, acceptedBy, notes = '' }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const scopedHashes = {};
      for (const file of this._acceptanceFiles(run)) {
        const key = this._relativizeStoredPath(file, undefined);
        if (!key || path.isAbsolute(key)) continue;
        scopedHashes[key] = this._hashFile(key);
      }

      run.humanAcceptance = {
        status: 'accepted',
        acceptedBy,
        acceptedAt: new Date().toISOString(),
        notes,
        scopedHashes
      };

      run.updatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);
      this._appendEvent(runId, 'HUMAN_ACCEPTANCE_RECORDED', { acceptedBy, notes, scopedHashes });

      return run.humanAcceptance;
    });
  }

  // MOSKILLS_NO_COMMIT_GATE=1 let a commit through while its proof was not
  // current. Record it, and send an accepted result back to the user: the
  // commit carries code nobody accepted, even if the working tree returns
  // to the proven bytes later.
  recordGateBypass({ runId, files, problems }) {
    return this.withLock(runId, () => {
      const run = this.getRun(runId);
      const accepted = run.humanAcceptance && run.humanAcceptance.status === 'accepted';
      if (accepted) {
        run.humanAcceptance.status = 'pending';
        run.humanAcceptance.invalidatedAt = new Date().toISOString();
        run.updatedAt = run.humanAcceptance.invalidatedAt;
        this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), run);
      }
      this._appendEvent(runId, 'COMMIT_GATE_BYPASSED', { files, problems, acceptanceReset: accepted }, 'user');
      if (accepted) this._appendEvent(runId, 'HUMAN_ACCEPTANCE_INVALIDATED', { reason: 'commit gate bypassed' });
      return { acceptanceReset: accepted };
    });
  }

  verifyHumanAcceptance({ runId, run = null }) {
    const currentRun = run || this.getRun(runId);
    if (!currentRun.humanAcceptance || currentRun.humanAcceptance.status !== 'accepted') {
      return { status: 'pending', invalidated: false };
    }

    const recorded = currentRun.humanAcceptance.scopedHashes || {};
    const next = {};
    let changed = false;
    let dirty = false;
    for (const [file, hash] of Object.entries(recorded)) {
      const rel = this._locateProofFile(file, hash, null);
      const current = rel ? this._hashFile(rel) : null;
      if (current !== hash) changed = true;
      const key = rel && current === hash ? rel : file;
      if (key !== file) dirty = true;
      next[key] = hash;
    }
    const scope = Array.isArray(currentRun.scope) ? currentRun.scope.map(file => {
      const hash = Object.prototype.hasOwnProperty.call(recorded, file) ? recorded[file] : undefined;
      const rel = this._relativizeStoredPath(file, hash);
      if (rel !== file) dirty = true;
      return rel;
    }) : null;

    if (changed) {
      currentRun.humanAcceptance.status = 'pending';
      currentRun.humanAcceptance.invalidatedAt = new Date().toISOString();
      this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), currentRun);
      this._appendEvent(runId, 'HUMAN_ACCEPTANCE_INVALIDATED', { reason: 'scope files changed' });
      return { status: 'pending', invalidated: true };
    }

    if (dirty) {
      currentRun.humanAcceptance.scopedHashes = next;
      if (scope) currentRun.scope = scope;
      // resume passes the run and writes it afterwards. A direct call persists now.
      if (!run) this._atomicWriteJson(path.join(this._getRunDir(runId), 'run.json'), currentRun);
    }

    return { status: 'accepted', invalidated: false };
  }
}

module.exports = { RunStateEngine, normalizeRepoPath };
