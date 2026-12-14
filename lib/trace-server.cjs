'use strict';
// Local HTTP + SSE realtime server and mountable router for the moskills n8n-style Flow webview.
// Used both standalone (`moskills trace`) and mounted inside `moskills dashboard` at `/flow`.
// Security: 127.0.0.1 only, Host allow-list, strict CSP (no inline scripts), CSRF guard on writes.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { checkLocalRequest, isLocalOrigin } = require('./local-http-guard.cjs');
const { readTraceEvents, buildFlowGraph, clearTraceEvents, sampleFlowEvents, traceFilePath } = require('./trace.cjs');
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

function snapshotSignature(targetDir) {
  const parts = [];
  const traceFile = traceFilePath(targetDir);
  try {
    const st = fs.statSync(traceFile);
    parts.push(`t:${st.size}:${st.mtimeMs}`);
  } catch {
    parts.push('t:0');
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

const SERVER_INFO_FILE = 'flow-server.json';

function serverInfoPath(targetDir) {
  return path.join(path.resolve(targetDir || process.cwd()), '.moskills', SERVER_INFO_FILE);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function writeServerInfo(targetDir, info) {
  try {
    const file = serverInfoPath(targetDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...info, pid: process.pid, startedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch {
    // non-fatal
  }
}

function readLiveServerInfo(targetDir) {
  const file = serverInfoPath(targetDir);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data && isPidAlive(data.pid) && typeof data.flowUrl === 'string') return data;
    try { fs.unlinkSync(file); } catch {}
  } catch {
    // ignore corrupt metadata
  }
  return null;
}

function removeServerInfo(targetDir, pid = process.pid) {
  const file = serverInfoPath(targetDir);
  try {
    if (!fs.existsSync(file)) return;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || data.pid === pid) fs.unlinkSync(file);
  } catch {
    // ignore
  }
}

function listFilesSafe(dir, extRe) {
  try {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && extRe.test(e.name))
      .map((e) => e.name)
      .sort();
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
    if (fs.existsSync(runsDir)) {
      for (const e of fs.readdirSync(runsDir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        try {
          const run = JSON.parse(fs.readFileSync(path.join(runsDir, e.name, 'run.json'), 'utf8'));
          const tasks = Array.isArray(run.tasks) ? run.tasks : [];
          const done = tasks.filter((t) => t.status === 'finished').length;
          const pendingVis = tasks.filter((t) => t.visualRequired && !t.visualVerified).map((t) => t.id);
          visualPending = visualPending.concat(pendingVis.map((tid) => `${e.name}/${tid}`));
          runs.push({ id: e.name, goal: run.goal || e.name, done, total: tasks.length, pendingVisual: pendingVis });
        } catch {}
      }
    }
  } catch {}

  const playgrounds = listFilesSafe(path.join(root, '.moskills', 'scratch'), /\.html?$/i);
  const diagrams = listFilesSafe(path.join(root, 'docs', 'diagrams'), /\.(png|svg|excalidraw|mmd)$/i);
  const hasDesignMd = fs.existsSync(path.join(root, 'design.md')) || fs.existsSync(path.join(root, 'docs', 'design.md'));
  const live = readLiveServerInfo(root);

  return {
    project: path.basename(root) || 'project',
    mountedInDashboard,
    liveServer: live,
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
        url: mountedInDashboard ? '/' : (live && live.dashboardUrl ? live.dashboardUrl : null),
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

function sendStaticSafe(res, baseDir, rawName, allowedExts) {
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
  // Guard against symlinks escaping baseDir.
  let realBase;
  let realFull;
  try {
    realBase = fs.realpathSync(baseDir);
    realFull = fs.realpathSync(full);
  } catch {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const realRel = path.relative(realBase, realFull);
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }
  const data = fs.readFileSync(realFull);
  res.writeHead(200, {
    'Content-Type': allowedExts[ext],
    'Cache-Control': 'no-store',
    ...(ext === '.html' || ext === '.htm' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'" } : {}),
  });
  res.end(data);
}

/**
 * Create a mountable handler for the Flow webview and its realtime SSE API.
 * Handles:
 *   GET  <pagePath>           -> HTML page (default '/flow', or '/' in standalone mode)
 *   GET  /assets/flow.css     -> stylesheet
 *   GET  /assets/flow.js      -> interactive canvas script
 *   GET  /api/trace           -> JSON { project, updatedAt, graph }
 *   GET  /api/trace/sample    -> JSON { project, updatedAt, graph } (read-only sample preview)
 *   GET  /api/trace/stream    -> Server-Sent Events pushing live graph snapshots
 *   POST /api/trace/clear     -> clears .moskills/trace.jsonl (guarded by local origin + X-Moskills-Action)
 */
function createTraceRouter({
  targetDir = process.cwd(),
  pagePaths = ['/flow'],
  showDashboardLink = false,
  title = 'moskills Flow',
} = {}) {
  const root = path.resolve(targetDir);
  const project = path.basename(root) || 'project';
  const clients = new Set();
  const watchers = [];
  let lastSig = '';
  let debounceTimer = null;
  let pollInterval = null;
  let watching = false;

  function buildPayload({ sample = false } = {}) {
    const events = sample ? sampleFlowEvents(root) : readTraceEvents(root);
    return {
      project,
      targetDir: root,
      sample,
      updatedAt: new Date().toISOString(),
      graph: buildFlowGraph(events),
    };
  }

  function broadcast(force = false) {
    if (clients.size === 0) return;
    const sig = snapshotSignature(root);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    const data = `event: trace\ndata: ${JSON.stringify(buildPayload())}\n\n`;
    for (const res of Array.from(clients)) {
      try {
        res.write(data);
      } catch {
        clients.delete(res);
      }
    }
  }

  function scheduleBroadcast() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => broadcast(false), 60);
  }

  function ensureWatchers() {
    if (watching) return;
    watching = true;
    lastSig = snapshotSignature(root);

    const watchDirs = [path.join(root, '.moskills'), path.join(root, '.moskills', 'runs')];
    for (const dir of watchDirs) {
      if (!fs.existsSync(dir)) continue;
      try {
        const w = fs.watch(dir, { persistent: false }, () => scheduleBroadcast());
        w.on('error', () => {});
        watchers.push(w);
      } catch {
        // fallback polling still catches every change
      }
    }

    // Fast 500ms stat-signature poll guarantees realtime push even if .moskills/ is created later.
    pollInterval = setInterval(() => {
      if (clients.size === 0) return;
      const sig = snapshotSignature(root);
      if (sig !== lastSig) broadcast(false);
    }, 500);
    if (pollInterval.unref) pollInterval.unref();
  }

  function close() {
    clearTimeout(debounceTimer);
    clearInterval(pollInterval);
    for (const w of watchers) {
      try { w.close(); } catch {}
    }
    watchers.length = 0;
    for (const res of Array.from(clients)) {
      try { res.end(); } catch {}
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
      sendStaticSafe(res, path.join(root, '.moskills', 'scratch'), scratchMatch[1], {
        '.html': 'text/html; charset=utf-8',
        '.htm': 'text/html; charset=utf-8',
      });
      return true;
    }

    const diagMatch = /^\/api\/visuals\/diagrams\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && diagMatch) {
      sendStaticSafe(res, path.join(root, 'docs', 'diagrams'), diagMatch[1], {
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
      res.write(`retry: 1500\n`);
      res.write(`event: trace\ndata: ${JSON.stringify(buildPayload())}\n\n`);
      clients.add(res);

      const keepAlive = setInterval(() => {
        try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); clients.delete(res); }
      }, 15000);
      if (keepAlive.unref) keepAlive.unref();

      req.on('close', () => {
        clearInterval(keepAlive);
        clients.delete(res);
      });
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
      clearTraceEvents(root);
      broadcast(true);
      sendJson(res, 200, { ok: true, message: 'Trace log cleared' });
      return true;
    }

    return false;
  }

  return { handle, broadcast, close, clients };
}

async function startTraceServer({
  targetDir = process.cwd(),
  port = 4051,
  host = '127.0.0.1',
  title = 'moskills Flow',
  fallbackOnBusy = false,
} = {}) {
  const router = createTraceRouter({
    targetDir,
    pagePaths: ['/', '/flow'],
    showDashboardLink: false,
    title,
  });

  const server = http.createServer((req, res) => {
    if (!checkLocalRequest(req, res)) return;
    const { pathname } = new URL(req.url, 'http://localhost');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (router.handle(req, res, pathname)) return;
    sendJson(res, 404, { error: 'not found' });
  });

  server.on('close', () => {
    router.close();
    removeServerInfo(targetDir);
  });

  return new Promise((resolve, reject) => {
    const onListening = () => {
      const addr = server.address();
      const url = `http://${host}:${addr.port}/`;
      writeServerInfo(targetDir, { mode: 'trace', port: addr.port, url, flowUrl: url, dashboardUrl: null });
      resolve({
        server,
        port: addr.port,
        host,
        url,
        broadcast: router.broadcast,
        close: () => {
          router.close();
          removeServerInfo(targetDir);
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
  removeServerInfo,
};
