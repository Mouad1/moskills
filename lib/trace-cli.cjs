'use strict';
// moskills trace — realtime n8n-style Flow webview + trace ledger CLI.
// Subcommands:
//   moskills trace [--target <dir>] [--port <n>]         Start live Flow webview (default)
//   moskills trace start [--target <dir>] [--port <n>]   Start Flow server in background and print URL
//   moskills trace stop [--target <dir>]                 Stop background Flow server (authenticated)
//   moskills trace url [--target <dir>]                  Print active verified Flow URL if running
//   moskills trace hook --host <h> --event <e>           Ingest a host hook JSON from stdin (fail-open)
//   moskills trace emit --title <t> [--category <c>] ... Record an explicit step
//   moskills trace list [--limit <n>] [--json]           Print recent steps in terminal
//   moskills trace clear [--target <dir>]                Clear .moskills/trace.jsonl
//   moskills trace demo [--target <dir>]                 Append a sample workflow sequence to trace.jsonl
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  recordTraceEvent,
  parseHookPayload,
  readTraceEvents,
  clearTraceEvents,
  sampleFlowEvents,
  assertSafeProjectPath,
  ensureLocalDotMoskillsGitignore,
} = require('./trace.cjs');
const {
  startTraceServer,
  readLiveServerInfo,
  readServerInfoByMode,
  removeServerInfo,
  checkLiveServerHealth,
  verifyLiveServer,
  requestAuthenticatedShutdown,
} = require('./trace-server.cjs');

const HELP = `Usage:
  moskills trace [--target <dir>] [--port <n>] [--title <text>]
  moskills trace start [--target <dir>] [--port <n>]   Start Flow server in background and print URL
  moskills trace stop [--target <dir>]                 Stop background Flow server
  moskills trace url [--target <dir>]                  Print active Flow URL if running
  moskills trace hook --host <claude-code|antigravity|opencode|cli> --event <name> [--target <dir>]
  moskills trace emit --title <text> [--category <agent|skill|hook|gate|run-state|git|moskills>]
                      [--kind <kind>] [--status <ok|running|warn|blocked|failed|info>]
                      [--summary <text>] [--why <reason>] [--trigger <name>]
                      [--host <name>] [--agent <name>] [--session <id>]
                      [--files <a,b>] [--command <cmd>] [--run <id>] [--task <id>]
                      [--duration <ms>] [--target <dir>]
  moskills trace list [--limit <n>] [--json] [--target <dir>]
  moskills trace clear [--target <dir>]
  moskills trace demo [--target <dir>]

Local realtime n8n-style Flow webview (127.0.0.1 only) showing every agent step
and every triggered moskills hook, skill, gate and run-state proof with Where,
When, Why and What.
`;

// Find nearest parent containing .moskills.json or .git so fallback cwd doesn't drop stray .moskills/ in subfolders.
function findProjectRoot(dir) {
  let cur = path.resolve(dir || process.cwd());
  for (let i = 0; i < 20; i++) {
    if (fs.existsSync(path.join(cur, '.moskills.json')) || fs.existsSync(path.join(cur, '.git'))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.resolve(dir || process.cwd());
}

function acquireStartLock(targetDir) {
  const root = path.resolve(targetDir);
  const lockFile = path.join(root, '.moskills', 'flow-server.lock');
  const moskillsDir = assertSafeProjectPath(root, lockFile);
  if (!fs.existsSync(moskillsDir)) fs.mkdirSync(moskillsDir, { recursive: true, mode: 0o700 });
  ensureLocalDotMoskillsGitignore(moskillsDir);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
      try { fs.writeFileSync(fd, `${process.pid}\n`, 'utf8'); } finally { fs.closeSync(fd); }
      return () => { try { fs.unlinkSync(lockFile); } catch {} };
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const st = fs.lstatSync(lockFile);
          if (!st.isSymbolicLink() && (Date.now() - st.mtimeMs) > 10000) {
            fs.unlinkSync(lockFile);
            continue;
          }
        } catch {}
        return null;
      }
      throw err;
    }
  }
  return null;
}

async function startBackgroundServer(targetDir, port = 4051, { portExplicit = false } = {}) {
  const root = path.resolve(targetDir);
  const existing = readLiveServerInfo(root);
  if (existing && await verifyLiveServer(existing)) {
    return { alreadyRunning: true, ...existing };
  }

  // Serialize concurrent starts with an exclusive lock; waiters poll until the winning start finishes.
  const releaseLock = acquireStartLock(root);
  if (!releaseLock) {
    const deadline = Date.now() + 3500;
    while (Date.now() < deadline) {
      const live = readLiveServerInfo(root);
      if (live && await verifyLiveServer(live)) return { alreadyRunning: true, ...live };
      await new Promise((r) => setTimeout(r, 80));
    }
    throw new Error('Another Flow server startup is in progress');
  }

  try {
    const recheck = readLiveServerInfo(root);
    if (recheck && await verifyLiveServer(recheck)) {
      return { alreadyRunning: true, ...recheck };
    }

    return await new Promise((resolve, reject) => {
      const args = [__filename, 'serve', '--target', root];
      if (portExplicit) args.push('--port', String(port));
      const child = spawn(
        process.execPath,
        args,
        { detached: true, stdio: 'ignore', env: { ...process.env } }
      );
      let settled = false;
      child.once('error', (err) => {
        if (!settled) { settled = true; reject(err); }
      });
      child.unref();

      const deadline = Date.now() + 3500;
      const poll = async () => {
        if (settled) return;
        const info = readServerInfoByMode(root, 'trace');
        if (info && await verifyLiveServer(info)) {
          settled = true;
          return resolve({ alreadyRunning: false, ...info });
        }
        if (Date.now() > deadline) {
          settled = true;
          return reject(new Error('Flow server did not start in time'));
        }
        setTimeout(poll, 70);
      };
      setTimeout(poll, 90);
    });
  } finally {
    releaseLock();
  }
}

function readStdin() {
  if (process.stdin.isTTY) return '';
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parseOpts(argv) {
  const opts = { target: process.cwd(), targetExplicit: false, port: 4051, portExplicit: false, title: 'moskills Flow', limit: 25 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--target') { opts.target = path.resolve(next()); opts.targetExplicit = true; }
    else if (a === '--port') { opts.port = Number.parseInt(next(), 10); opts.portExplicit = true; }
    else if (a === '--title') opts.title = next();
    else if (a === '--host') opts.host = next();
    else if (a === '--event') opts.event = next();
    else if (a === '--category') opts.category = next();
    else if (a === '--kind') opts.kind = next();
    else if (a === '--status') opts.status = next();
    else if (a === '--summary') opts.summary = next();
    else if (a === '--why' || a === '--reason') opts.why = next();
    else if (a === '--trigger') opts.trigger = next();
    else if (a === '--agent') opts.agent = next();
    else if (a === '--session') opts.session = next();
    else if (a === '--files') opts.files = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--command') opts.command = next();
    else if (a === '--run') opts.runId = next();
    else if (a === '--task') opts.taskId = next();
    else if (a === '--parent') opts.parentId = next();
    else if (a === '--duration') opts.durationMs = Number.parseInt(next(), 10);
    else if (a === '--input') opts.input = next();
    else if (a === '--output') opts.output = next();
    else if (a === '--limit') opts.limit = Number.parseInt(next(), 10);
    else if (a === '--json') opts.json = true;
    else throw new Error(`unknown option ${a}`);
  }
  return opts;
}

async function runCli(argv = process.argv.slice(2)) {
  const first = argv[0];
  if (first === '--help' || first === '-h' || first === 'help') {
    process.stdout.write(HELP);
    return 0;
  }

  const subcommands = new Set(['serve', 'start', 'stop', 'url', 'hook', 'emit', 'list', 'clear', 'demo']);
  const sub = subcommands.has(first) ? first : 'serve';
  const rest = subcommands.has(first) ? argv.slice(1) : argv;

  let opts;
  try {
    opts = parseOpts(rest);
  } catch (err) {
    if (sub === 'hook') return 0; // hooks must always fail open
    process.stderr.write(`${err.message}\n\n${HELP}`);
    return 2;
  }

  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (sub === 'start') {
    if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
      process.stderr.write('--port must be 0–65535\n');
      return 2;
    }
    const info = await startBackgroundServer(opts.target, opts.port, { portExplicit: opts.portExplicit });
    process.stdout.write(`moskills Flow: ${info.flowUrl}${info.dashboardUrl ? ` (Dashboard: ${info.dashboardUrl})` : ''}${info.alreadyRunning ? ' [already running]' : ''}\n`);
    return 0;
  }

  if (sub === 'url') {
    const info = readLiveServerInfo(opts.target);
    if (!info || !(await verifyLiveServer(info))) {
      process.stdout.write('moskills Flow is not running. Start with: moskills trace start (or moskills dashboard)\n');
      return 1;
    }
    process.stdout.write(`${info.flowUrl}\n`);
    return 0;
  }

  if (sub === 'stop') {
    // Only stop standalone background trace servers, verified and authenticated via token (never dashboard or unrelated PID).
    const info = readServerInfoByMode(opts.target, 'trace');
    if (!info) {
      process.stdout.write('moskills Flow is not running.\n');
      return 0;
    }
    const health = await checkLiveServerHealth(info);
    if (health === 'mismatch') {
      removeServerInfo(opts.target, { mode: 'trace', pid: info.pid });
      process.stdout.write('Removed stale moskills Flow metadata (server not active).\n');
      return 0;
    }
    if (health === 'inconclusive') {
      process.stderr.write(`moskills Flow (pid ${info.pid}) did not answer health check; keeping metadata.\n`);
      return 1;
    }
    const res = await requestAuthenticatedShutdown(info);
    if (!res.ok) {
      process.stderr.write(`Could not stop moskills Flow cleanly (${res.reason || res.status}).\n`);
      return 1;
    }
    removeServerInfo(opts.target, { mode: 'trace', pid: info.pid });
    process.stdout.write(`Stopped moskills Flow (pid ${info.pid}).\n`);
    return 0;
  }

  if (sub === 'hook') {
    // Fail-open hook ingestion: never block an agent, never throw.
    try {
      const raw = readStdin();
      let payload = {};
      if (raw && raw.trim()) {
        try { payload = JSON.parse(raw); } catch { payload = {}; }
      }
      // Explicit --target (e.g. CLAUDE_PROJECT_DIR) always wins as the ledger root;
      // payload.cwd is preserved in where.cwd and only used as fallback resolved to project root.
      const fallbackDir = (payload && (payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]))) || opts.target;
      const projectDir = opts.targetExplicit ? opts.target : findProjectRoot(fallbackDir);

      const ev = parseHookPayload({
        host: opts.host || 'claude-code',
        event: opts.event || '',
        payload,
        projectDir,
      });
      recordTraceEvent(projectDir, ev);

      // At SessionStart, verify live local server via /api/trace/health before announcing canonical loopback URL.
      const evName = String(opts.event || '').toLowerCase();
      if ((evName === 'sessionstart' || evName === 'session-start') && process.env.MOSKILLS_NO_TRACE !== '1') {
        let live = readLiveServerInfo(projectDir);
        if (live && !(await verifyLiveServer(live))) live = null;
        if (!live && process.env.MOSKILLS_AUTO_FLOW === '1') {
          try { live = await startBackgroundServer(projectDir, 0, { portExplicit: true }); } catch {}
        }
        const msg = live
          ? `moskills Live Flow is running at ${live.flowUrl}${live.dashboardUrl ? ` (Dashboard: ${live.dashboardUrl})` : ''}. Share this URL with the user so they can track every agent & moskills step live (plus Playgrounds, Diagrams, Design Tokens, and Visual Gates under Visuals).`
          : `moskills Live Flow is recording steps automatically to .moskills/trace.jsonl. Offer to launch the realtime n8n-style viewer with \`moskills trace start\` (or \`moskills dashboard\` for Overview + /flow + Visuals suite) and share the URL with the user.`;
        if ((opts.host || 'claude-code') === 'claude-code') {
          process.stdout.write(JSON.stringify({
            hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: msg },
          }) + '\n');
        }
      }
    } catch {
      // fail open
    }
    return 0;
  }

  if (sub === 'emit') {
    const ev = recordTraceEvent(opts.target, {
      sessionId: opts.session || 'cli',
      parentId: opts.parentId || null,
      category: opts.category || 'moskills',
      kind: opts.kind || 'step',
      status: opts.status || 'ok',
      what: {
        title: opts.title || opts.kind || 'Step',
        action: opts.kind || 'emit',
        summary: opts.summary || '',
        input: opts.input || '',
        output: opts.output || '',
      },
      where: {
        host: opts.host || 'cli',
        agent: opts.agent || 'main',
        cwd: opts.target,
        files: opts.files || [],
        command: opts.command || '',
        runId: opts.runId || null,
        taskId: opts.taskId || null,
      },
      when: Number.isFinite(opts.durationMs) ? { durationMs: opts.durationMs } : undefined,
      why: {
        trigger: opts.trigger || 'cli',
        reason: opts.why || '',
      },
    });
    if (opts.json && ev) process.stdout.write(JSON.stringify(ev) + '\n');
    return 0;
  }

  if (sub === 'list') {
    const events = readTraceEvents(opts.target, { limit: Number.isFinite(opts.limit) ? opts.limit : 25 });
    if (opts.json) {
      process.stdout.write(JSON.stringify(events, null, 2) + '\n');
      return 0;
    }
    if (!events.length) {
      process.stdout.write('No trace events yet. Start working or run: moskills trace demo\n');
      return 0;
    }
    for (const e of events) {
      const time = (e.when.startedAt || e.ts || '').slice(11, 19);
      const dur = Number.isFinite(e.when.durationMs) ? ` (${e.when.durationMs}ms)` : '';
      const where = [e.where.host, ...(e.where.files || []).slice(0, 1)].filter(Boolean).join(' · ');
      const why = e.why.reason || e.why.trigger || '';
      process.stdout.write(`${time} [${e.status.toUpperCase()}] [${e.category}] ${e.what.title}${dur} | where: ${where} | why: ${why}\n`);
    }
    return 0;
  }

  if (sub === 'clear') {
    const ok = clearTraceEvents(opts.target);
    if (!ok) {
      process.stderr.write('Could not clear trace log.\n');
      return 1;
    }
    process.stdout.write('Trace cleared.\n');
    return 0;
  }

  if (sub === 'demo') {
    const samples = sampleFlowEvents(opts.target);
    for (const ev of samples) recordTraceEvent(opts.target, ev);
    process.stdout.write(`Appended ${samples.length} sample flow events to ${path.join(opts.target, '.moskills', 'trace.jsonl')}\n`);
    return 0;
  }

  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    process.stderr.write('--port must be 0–65535\n');
    return 2;
  }
  const srv = await startTraceServer({
    targetDir: opts.target,
    port: opts.port,
    title: opts.title,
    fallbackOnBusy: !opts.portExplicit,
  });
  process.stdout.write(`moskills Flow: http://127.0.0.1:${srv.port}/\n`);
  const stop = () => srv.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return null;
}

if (require.main === module) {
  runCli().then((code) => {
    if (typeof code === 'number') process.exit(code);
  }).catch((err) => {
    process.stderr.write(`Trace error: ${err.message}\n`);
    process.exit(1);
  });
}

module.exports = { runCli, findProjectRoot };
