'use strict';
// Local HTTP + SSE realtime server and mountable router for the moskills n8n-style Flow webview.
// Used both standalone (`moskills trace`) and mounted inside `moskills dashboard` at `/flow`.
// Security: 127.0.0.1 only, Host allow-list, strict CSP, sandboxed artifact serving,
// symlink-safe metadata, authenticated shutdown, and SSE backpressure + cleanup.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { checkLocalRequest, isLocalOrigin } = require('./local-http-guard.cjs');
const {
  readTraceEvents,
  buildFlowGraph,
  clearTraceEvents,
  sampleFlowEvents,
  traceFilePath,
  traceMetaPath,
  assertSafeProjectPath,
  ensureLocalDotMoskillsGitignore,
} = require('./trace.cjs');
const { RunStateEngine } = require('./run-state.cjs');
const { acceptanceStatus, visualStatus } = require('./run-notes.cjs');
const { flowHtml, FLOW_CSS, FLOW_JS } = require('./trace-ui.cjs');

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

const FLOW_INFO_FILE = 'flow-server.json';
const DASHBOARD_INFO_FILE = 'dashboard-server.json';
const STALL_TIMEOUT_MS = 10000;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function infoFileName(mode = 'trace') {
  return mode === 'dashboard' ? DASHBOARD_INFO_FILE : FLOW_INFO_FILE;
}

function serverInfoPath(targetDir, mode = 'trace') {
  return path.join(path.resolve(targetDir || process.cwd()), '.moskills', infoFileName(mode));
}

// Treat EPERM as NOT owned by this user — never claim pid 1 or another user's process.
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Reconstruct canonical loopback URLs strictly from validated port and mode (never trust raw URL strings).
function buildCanonicalUrls(port, mode) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (mode === 'dashboard') {
    return {
      url: `http://127.0.0.1:${port}/`,
      dashboardUrl: `http://127.0.0.1:${port}/`,
      flowUrl: `http://127.0.0.1:${port}/flow`,
    };
  }
  if (mode === 'trace') {
    return {
      url: `http://127.0.0.1:${port}/`,
      dashboardUrl: null,
      flowUrl: `http://127.0.0.1:${port}/`,
    };
  }
  return null;
}

function writeServerInfo(targetDir, { mode = 'trace', port, token } = {}) {
  try {
    const root = path.resolve(targetDir || process.cwd());
    const file = serverInfoPath(root, mode);
    const urls = buildCanonicalUrls(port, mode);
    if (!urls) return false;
    const moskillsDir = assertSafeProjectPath(root, file);
    if (!fs.existsSync(moskillsDir)) {
      fs.mkdirSync(moskillsDir, { recursive: true, mode: 0o700 });
    }
    ensureLocalDotMoskillsGitignore(moskillsDir);
    assertSafeProjectPath(root, file);

    const payload = {
      pid: process.pid,
      mode,
      port,
      token: String(token || ''),
      startedAt: new Date().toISOString(),
    };
    const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(tmp, flags, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(payload, null, 2) + '\n', 'utf8'); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

function readServerInfoByMode(targetDir, mode = 'trace') {
  const root = path.resolve(targetDir || process.cwd());
  const file = serverInfoPath(root, mode);
  if (!fs.existsSync(file)) return null;
  try {
    assertSafeProjectPath(root, file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.mode !== mode || !isPidAlive(data.pid)) {
      try { fs.unlinkSync(file); } catch {}
      return null;
    }
    const urls = buildCanonicalUrls(data.port, data.mode);
    if (!urls) {
      try { fs.unlinkSync(file); } catch {}
      return null;
    }
    return {
      pid: data.pid,
      mode: data.mode,
      port: data.port,
      token: typeof data.token === 'string' ? data.token : '',
      startedAt: data.startedAt || null,
      ...urls,
    };
  } catch {
    return null;
  }
}

// Read live server info. When mode is omitted, prefers standalone trace, else dashboard.
function readLiveServerInfo(targetDir, { mode } = {}) {
  if (mode) return readServerInfoByMode(targetDir, mode);
  return readServerInfoByMode(targetDir, 'trace') || readServerInfoByMode(targetDir, 'dashboard');
}

function removeServerInfo(targetDir, { mode = 'trace', pid = process.pid } = {}) {
  const root = path.resolve(targetDir || process.cwd());
  const file = serverInfoPath(root, mode);
  try {
    if (!fs.existsSync(file)) return;
    assertSafeProjectPath(root, file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.pid === pid) fs.unlinkSync(file);
  } catch {
    // ignore
  }
}

// Detailed health check returning 'ok' | 'mismatch' | 'inconclusive' so stop never deletes valid metadata on a transient timeout.
function checkLiveServerHealth(info, { timeoutMs = 1200 } = {}) {
  if (!info || !Number.isInteger(info.port)) return Promise.resolve('mismatch');
  if (!isPidAlive(info.pid)) return Promise.resolve('mismatch');
  return new Promise((resolve) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port: info.port,
        path: '/api/trace/health',
        headers: { Host: `127.0.0.1:${info.port}` },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve('mismatch');
          try {
            const parsed = JSON.parse(body);
            resolve(parsed && parsed.ok === true && parsed.pid === info.pid && parsed.mode === info.mode ? 'ok' : 'mismatch');
          } catch {
            resolve('mismatch');
          }
        });
      }
    );
    req.on('timeout', () => { req.destroy(); resolve('inconclusive'); });
    req.on('error', (err) => {
      if (err && err.code === 'ECONNREFUSED') resolve('mismatch');
      else resolve('inconclusive');
    });
  });
}

async function verifyLiveServer(info, opts) {
  return (await checkLiveServerHealth(info, opts)) === 'ok';
}

// Authenticated shutdown for background standalone trace servers (never kills unrelated PIDs or dashboard).
function requestAuthenticatedShutdown(info, { timeoutMs = 1500 } = {}) {
  if (!info || info.mode !== 'trace' || !info.token || !Number.isInteger(info.port)) {
    return Promise.resolve({ ok: false, reason: 'invalid trace server metadata' });
  }
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: info.port,
        method: 'POST',
        path: '/api/trace/shutdown',
        headers: {
          Host: `127.0.0.1:${info.port}`,
          'Content-Type': 'application/json',
          'X-Moskills-Action': '1',
          'X-Moskills-Token': info.token,
        },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => resolve({ ok: res.statusCode === 200, status: res.statusCode, body }));
      }
    );
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
    req.on('error', (err) => resolve({ ok: false, reason: err.message }));
    req.end('{}');
  });
}

function snapshotSignature(targetDir) {
  const parts = [];
  for (const [tag, file] of [['t', traceFilePath(targetDir)], ['m', traceMetaPath(targetDir)]]) {
    try {
      const st = fs.statSync(file);
      parts.push(`${tag}:${st.size}:${st.mtimeMs}`);
    } catch {
      parts.push(`${tag}:0`);
    }
  }
  const runsDir = path.join(path.resolve(targetDir), '.moskills', 'runs');
  try {
    for (const entry of fs.readdirSync(runsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const f of ['events.ndjson', 'events.jsonl', 'run.json']) {
        try {
          const st = fs.statSync(path.join(runsDir, entry.name, f));
          parts.push(`r:${entry.name}:${f}:${st.size}:${st.mtimeMs}`);
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return parts.join('|');
}

function listFilesSafe(projectRoot, dir, extRe) {
  try {
    if (!fs.existsSync(dir)) return [];
    const realProject = fs.realpathSync(projectRoot);
    const dst = fs.lstatSync(dir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return [];
    const realDir = fs.realpathSync(dir);
    const dirRel = path.relative(realProject, realDir);
    if (!dirRel || dirRel.startsWith('..') || path.isAbsolute(dirRel)) return [];

    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!extRe.test(e.name) || e.isSymbolicLink() || !e.isFile()) continue;
      try {
        const realFile = fs.realpathSync(path.join(dir, e.name));
        const fileRel = path.relative(realProject, realFile);
        if (fileRel && !fileRel.startsWith('..') && !path.isAbsolute(fileRel)) {
          out.push(e.name);
        }
      } catch {
        // skip unreadable/dangling entry
      }
    }
    return out.sort();
  } catch {
    return [];
  }
}

// Discover all live moskills visual capabilities & artifacts in this project.
function discoverVisualTools(targetDir, { mountedInDashboard = false } = {}) {
  const root = path.resolve(targetDir || process.cwd());
  const runsDir = path.join(root, '.moskills', 'runs');
  const runs = [];
  let visualPending = [];

  try {
    assertSafeProjectPath(root, null);
    const realRoot = fs.realpathSync(root);
    if (fs.existsSync(runsDir)) {
      const rst = fs.lstatSync(runsDir);
      const rrel = path.relative(realRoot, fs.realpathSync(runsDir));
      if (!rst.isSymbolicLink() && rst.isDirectory() && rrel && !rrel.startsWith('..') && !path.isAbsolute(rrel)) {
        const engine = new RunStateEngine(root);
        for (const e of fs.readdirSync(runsDir, { withFileTypes: true })) {
          if (!e.isDirectory() || e.isSymbolicLink()) continue;
          const runDirPath = path.join(runsDir, e.name);
          const runJsonPath = path.join(runDirPath, 'run.json');
          try {
            if (!fs.existsSync(runJsonPath)) continue;
            const jst = fs.lstatSync(runJsonPath);
            if (jst.isSymbolicLink() || !jst.isFile()) continue;
            const rdirRel = path.relative(realRoot, fs.realpathSync(runDirPath));
            const rjsonRel = path.relative(realRoot, fs.realpathSync(runJsonPath));
            if (!rdirRel || rdirRel.startsWith('..') || path.isAbsolute(rdirRel)) continue;
            if (!rjsonRel || rjsonRel.startsWith('..') || path.isAbsolute(rjsonRel)) continue;
            const run = engine.getRun(e.name);
            const tasks = Array.isArray(run.tasks) ? run.tasks : [];
            const done = tasks.filter((t) => t.status === 'finished').length;
            const acc = acceptanceStatus(engine, run);
            const pendingVis = [];
            for (const task of tasks) {
              const vs = visualStatus(engine, run, task, acc);
              if (vs && !vs.ok) pendingVis.push(task.id);
            }
            visualPending = visualPending.concat(pendingVis.map((tid) => `${e.name}/${tid}`));
            runs.push({ id: e.name, goal: run.goal || e.name, done, total: tasks.length, pendingVisual: pendingVis });
          } catch {
            // skip unreadable run
          }
        }
      }
    }
  } catch {
    // ignore
  }

  const playgrounds = listFilesSafe(root, path.join(root, '.moskills', 'scratch'), /\.html?$/i);
  const diagrams = listFilesSafe(root, path.join(root, 'docs', 'diagrams'), /\.(png|svg|excalidraw|mmd)$/i);
  const hasDesignMd = fs.existsSync(path.join(root, 'design.md')) || fs.existsSync(path.join(root, 'docs', 'design.md'));
  const dashInfo = readServerInfoByMode(root, 'dashboard');

  return {
    project: path.basename(root) || 'project',
    mountedInDashboard,
    tools: [
      {
        id: 'live-flow',
        name: 'Live Flow Canvas',
        badge: 'n8n-style · Live',
        status: 'active',
        description: 'Realtime node graph of every agent turn, tool call, skill, hook, gate, and run-state proof with What / Where / When / Why.',
        url: mountedInDashboard ? '/flow' : '/',
        command: 'moskills trace start',
      },
      {
        id: 'panel-dashboard',
        name: 'Panel Dashboard',
        badge: mountedInDashboard ? 'Running' : 'Local UI',
        status: mountedInDashboard ? 'active' : 'ready',
        description: 'Zero-dependency multi-panel dashboard combining Runs, Live Flow summary, and custom --panels plugins.',
        url: mountedInDashboard ? '/' : (dashInfo ? dashInfo.dashboardUrl : null),
        command: 'moskills dashboard',
      },
      {
        id: 'run-state-dashboard',
        name: 'Run-State Inspector',
        badge: runs.length ? `${runs.length} run${runs.length === 1 ? '' : 's'}` : 'On demand',
        status: runs.length ? 'ready' : 'idle',
        description: 'Single-run SSE dashboard for Brief & Goal, Tasks & Quality Gates, Agent Leases, Diff Impact, and Human Acceptance.',
        command: runs.length ? `moskills run-state dashboard --run ${runs[0].id}` : 'moskills run-state dashboard --run default',
        items: runs.slice(0, 5).map((r) => ({
          label: `${r.id}: ${r.goal} (${r.done}/${r.total})`,
          command: `moskills run-state dashboard --run ${r.id}`,
        })),
      },
      {
        id: 'playground',
        name: 'Interactive Playground',
        badge: playgrounds.length ? `${playgrounds.length} page${playgrounds.length === 1 ? '' : 's'}` : '/playground',
        status: playgrounds.length ? 'active' : 'ready',
        description: 'Ask the agent to compare options or parameters to generate a static HTML playground with live sliders & toggles.',
        command: '/playground',
        items: playgrounds.slice(0, 8).map((f) => ({
          label: f,
          url: `/api/visuals/scratch/${encodeURIComponent(f)}`,
        })),
      },
      {
        id: 'system-diagrams',
        name: 'System Diagrams',
        badge: diagrams.length ? `${diagrams.length} file${diagrams.length === 1 ? '' : 's'}` : '/system-diagrams',
        status: diagrams.length ? 'active' : 'ready',
        description: 'Zoom-in / zoom-out Excalidraw & Mermaid diagrams explaining project architecture, flows, and module boundaries.',
        command: '/system-diagrams',
        items: diagrams.slice(0, 10).map((f) => ({
          label: f,
          url: /\.(png|svg)$/i.test(f) ? `/api/visuals/diagrams/${encodeURIComponent(f)}` : null,
        })),
      },
      {
        id: 'design-system',
        name: 'Design System Tokens',
        badge: hasDesignMd ? 'design.md found' : '/design-system',
        status: hasDesignMd ? 'active' : 'ready',
        description: 'Single design.md source of truth for palette, typography, spacing, and verified CSS variables.',
        command: hasDesignMd ? 'moskills design check' : '/design-system',
      },
      {
        id: 'visual-gate',
        name: 'Visual Proof Gate',
        badge: visualPending.length ? `${visualPending.length} awaiting look` : 'Auto-armed',
        status: visualPending.length ? 'warn' : 'ready',
        description: 'Automatically flags edits to UI files (.tsx, .jsx, .vue, .svelte, .css, .html) so done requires a screenshot or user look.',
        command: 'moskills visual-flag',
        items: visualPending.map((v) => ({ label: `Awaiting visual proof: ${v}` })),
      },
    ],
  };
}

// Serve static project artifacts strictly sandboxed (opaque null origin — NO allow-same-origin),
// verifying both the artifact directory AND target file resolve strictly inside projectRoot.
function sendStaticSafe(projectRoot, res, baseDir, rawName, allowedExts) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawName || '');
  } catch {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const name = path.basename(decoded);
  const ext = path.extname(name).toLowerCase();
  if (!name || name !== decoded || !allowedExts[ext]) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const full = path.resolve(baseDir, name);
  const rel = path.relative(path.resolve(baseDir), full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(full)) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  let realProject;
  let realBase;
  let realFull;
  try {
    realProject = fs.realpathSync(projectRoot);
    realBase = fs.realpathSync(baseDir);
    realFull = fs.realpathSync(full);
  } catch {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const baseInProject = path.relative(realProject, realBase);
  const fullInBase = path.relative(realBase, realFull);
  const fullInProject = path.relative(realProject, realFull);
  if (
    !baseInProject || baseInProject.startsWith('..') || path.isAbsolute(baseInProject) ||
    !fullInBase || fullInBase.startsWith('..') || path.isAbsolute(fullInBase) ||
    !fullInProject || fullInProject.startsWith('..') || path.isAbsolute(fullInProject)
  ) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  let artifactCsp = "default-src 'none'; sandbox";
  if (ext === '.svg') {
    // Disable scripting completely in SVGs and isolate origin via sandbox.
    artifactCsp = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
  } else if (ext === '.html' || ext === '.htm') {
    // Interactive playgrounds may run inline JS inside an opaque sandboxed origin (no allow-same-origin).
    artifactCsp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; sandbox allow-scripts";
  }

  const data = fs.readFileSync(realFull);
  res.writeHead(200, {
    'Content-Type': allowedExts[ext],
    'Cache-Control': 'no-store',
    'Content-Security-Policy': artifactCsp,
  });
  res.end(data);
}

function createTraceRouter({
  targetDir = process.cwd(),
  pagePaths = ['/flow'],
  showDashboardLink = false,
  title = 'moskills Flow',
  mode = 'trace',
  shutdownToken = null,
  onShutdown = null,
} = {}) {
  const root = path.resolve(targetDir);
  const project = path.basename(root) || 'project';
  const clients = new Set(); // Set<{ res, draining, pending, stallTimer, keepAlive }>
  const watchers = [];
  let lastSig = '';
  let debounceTimer = null;
  let pollInterval = null;
  let watching = false;

  function buildPayload({ sample = false } = {}) {
    const events = sample ? sampleFlowEvents(root) : readTraceEvents(root);
    return {
      project,
      sample,
      updatedAt: new Date().toISOString(),
      graph: buildFlowGraph(events),
    };
  }

  function removeClient(client) {
    if (!clients.has(client)) return;
    clients.delete(client);
    clearInterval(client.keepAlive);
    clearTimeout(client.stallTimer);
    if (clients.size === 0) stopWatchers();
  }

  function writeToClient(client, chunk) {
    if (client.draining) {
      // Coalesce latest snapshot while socket buffer drains so slow clients never accumulate unbounded frames.
      client.pending = chunk;
      return;
    }
    try {
      const ok = client.res.write(chunk);
      if (!ok) {
        client.draining = true;
        clearTimeout(client.stallTimer);
        client.stallTimer = setTimeout(() => {
          client.pending = null;
          try { client.res.destroy(); } catch {}
          removeClient(client);
        }, STALL_TIMEOUT_MS);
        if (client.stallTimer.unref) client.stallTimer.unref();
        client.res.once('drain', () => {
          clearTimeout(client.stallTimer);
          client.draining = false;
          if (client.pending !== null && clients.has(client)) {
            const next = client.pending;
            client.pending = null;
            writeToClient(client, next);
          }
        });
      }
    } catch {
      removeClient(client);
    }
  }

  function broadcast(force = false) {
    if (clients.size === 0) return;
    const sig = snapshotSignature(root);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const data = `event: trace\ndata: ${JSON.stringify(buildPayload())}\n\n`;
    for (const client of Array.from(clients)) {
      writeToClient(client, data);
    }
  }

  function scheduleBroadcast() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => broadcast(false), 60);
  }

  function stopWatchers() {
    watching = false;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    clearInterval(pollInterval);
    pollInterval = null;
    for (const w of watchers) {
      try { w.close(); } catch {}
    }
    watchers.length = 0;
  }

  function ensureWatchers() {
    if (watching) return;
    watching = true;
    lastSig = snapshotSignature(root);

    const moskillsDir = path.join(root, '.moskills');
    if (fs.existsSync(moskillsDir)) {
      try {
        const w = fs.watch(moskillsDir, { persistent: false }, () => scheduleBroadcast());
        w.on('error', () => {});
        watchers.push(w);
      } catch {
        // fallback polling still catches every change
      }
    }

    pollInterval = setInterval(() => {
      if (clients.size === 0) {
        stopWatchers();
        return;
      }
      const sig = snapshotSignature(root);
      if (sig !== lastSig) broadcast(false);
    }, 500);
    if (pollInterval.unref) pollInterval.unref();
  }

  function close() {
    stopWatchers();
    for (const client of Array.from(clients)) {
      clearInterval(client.keepAlive);
      clearTimeout(client.stallTimer);
      try { client.res.end(); } catch {}
    }
    clients.clear();
  }

  function handle(req, res, pathname) {
    if (req.method === 'GET' && pagePaths.includes(pathname)) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': CSP,
        'Cache-Control': 'no-store',
      });
      res.end(flowHtml({
        title: escapeHtml(title),
        project: escapeHtml(project),
        showDashboardLink,
      }));
      return true;
    }

    if (req.method === 'GET' && pathname === '/assets/flow.css') {
      res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(FLOW_CSS);
      return true;
    }

    if (req.method === 'GET' && pathname === '/assets/flow.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(FLOW_JS);
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/trace/health') {
      sendJson(res, 200, { ok: true, mode, pid: process.pid, project });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/trace') {
      sendJson(res, 200, buildPayload());
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/trace/sample') {
      sendJson(res, 200, buildPayload({ sample: true }));
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/trace/visuals') {
      sendJson(res, 200, discoverVisualTools(root, { mountedInDashboard: showDashboardLink }));
      return true;
    }

    const scratchMatch = /^\/api\/visuals\/scratch\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && scratchMatch) {
      sendStaticSafe(root, res, path.join(root, '.moskills', 'scratch'), scratchMatch[1], {
        '.html': 'text/html; charset=utf-8',
        '.htm': 'text/html; charset=utf-8',
      });
      return true;
    }

    const diagMatch = /^\/api\/visuals\/diagrams\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && diagMatch) {
      sendStaticSafe(root, res, path.join(root, 'docs', 'diagrams'), diagMatch[1], {
        '.png': 'image/png',
        '.svg': 'image/svg+xml; charset=utf-8',
      });
      return true;
    }

    if (req.method === 'GET' && pathname === '/api/trace/stream') {
      ensureWatchers();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      const client = { res, draining: false, pending: null, stallTimer: null, keepAlive: null };
      clients.add(client);
      writeToClient(client, `retry: 1500\nevent: trace\ndata: ${JSON.stringify(buildPayload())}\n\n`);

      client.keepAlive = setInterval(() => {
        if (!client.draining) {
          try { res.write(': ping\n\n'); } catch { removeClient(client); }
        }
      }, 15000);
      if (client.keepAlive.unref) client.keepAlive.unref();

      req.on('close', () => removeClient(client));
      res.on('close', () => removeClient(client));
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/trace/clear') {
      const origin = req.headers.origin;
      if (origin && !isLocalOrigin(origin)) {
        sendJson(res, 403, { error: 'cross-origin write refused' });
        return true;
      }
      if (req.headers['x-moskills-action'] !== '1') {
        sendJson(res, 403, { error: 'missing X-Moskills-Action header' });
        return true;
      }
      const cleared = clearTraceEvents(root);
      if (!cleared) {
        sendJson(res, 500, { error: 'could not clear trace log' });
        return true;
      }
      broadcast(true);
      sendJson(res, 200, { ok: true, message: 'Trace log cleared' });
      return true;
    }

    if (req.method === 'POST' && pathname === '/api/trace/shutdown') {
      const origin = req.headers.origin;
      if (origin && !isLocalOrigin(origin)) {
        sendJson(res, 403, { error: 'cross-origin write refused' });
        return true;
      }
      if (req.headers['x-moskills-action'] !== '1') {
        sendJson(res, 403, { error: 'missing X-Moskills-Action header' });
        return true;
      }
      if (mode !== 'trace' || !shutdownToken || typeof onShutdown !== 'function') {
        sendJson(res, 403, { error: 'shutdown not allowed on this server' });
        return true;
      }
      const provided = String(req.headers['x-moskills-token'] || '');
      const a = Buffer.from(provided);
      const b = Buffer.from(shutdownToken);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        sendJson(res, 403, { error: 'invalid shutdown token' });
        return true;
      }
      sendJson(res, 200, { ok: true, message: 'Shutting down' });
      setImmediate(() => onShutdown());
      return true;
    }

    return false;
  }

  return {
    handle,
    broadcast,
    close,
    clients,
    isWatching: () => watching,
  };
}

async function startTraceServer({
  targetDir = process.cwd(),
  port = 4051,
  host = '127.0.0.1',
  title = 'moskills Flow',
  fallbackOnBusy = false,
} = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  let server;
  const router = createTraceRouter({
    targetDir,
    pagePaths: ['/', '/flow'],
    showDashboardLink: false,
    title,
    mode: 'trace',
    shutdownToken: token,
    onShutdown: () => {
      router.close();
      removeServerInfo(targetDir, { mode: 'trace' });
      if (server) server.close(() => process.exit(0));
    },
  });

  server = http.createServer((req, res) => {
    if (!checkLocalRequest(req, res)) return;
    const { pathname } = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (router.handle(req, res, pathname)) return;
    sendJson(res, 404, { error: 'not found' });
  });

  server.on('close', () => {
    router.close();
    removeServerInfo(targetDir, { mode: 'trace' });
  });

  return new Promise((resolve, reject) => {
    const onListening = () => {
      const addr = server.address();
      const url = `http://${host}:${addr.port}/`;
      const saved = writeServerInfo(targetDir, { mode: 'trace', port: addr.port, token });
      if (!saved) {
        router.close();
        server.close(() => reject(new Error('could not publish trace server metadata')));
        return;
      }
      resolve({
        server,
        port: addr.port,
        host,
        url,
        token,
        router,
        broadcast: router.broadcast,
        close: () => {
          router.close();
          removeServerInfo(targetDir, { mode: 'trace' });
          return new Promise((r) => server.close(r));
        },
      });
    };
    const onError = (err) => {
      if (fallbackOnBusy && err && err.code === 'EADDRINUSE' && port !== 0) {
        fallbackOnBusy = false;
        server.listen(0, host);
        return;
      }
      reject(err);
    };
    server.on('listening', onListening);
    server.on('error', onError);
    server.listen(port, host);
  });
}

module.exports = {
  createTraceRouter,
  startTraceServer,
  discoverVisualTools,
  writeServerInfo,
  readLiveServerInfo,
  readServerInfoByMode,
  removeServerInfo,
  checkLiveServerHealth,
  verifyLiveServer,
  requestAuthenticatedShutdown,
  buildCanonicalUrls,
  isPidAlive,
};
