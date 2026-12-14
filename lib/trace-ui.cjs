'use strict';
// Realtime n8n-style Flow webview HTML, CSS, and client JS.
// Zero dependencies, strict CSP (no inline scripts or event handlers), light & dark theme,
// interactive dotted pan/zoom/drag canvas, SVG Bezier connectors, and 4W Inspector drawer.

function flowHtml({ title = 'moskills Flow', project = 'project', showDashboardLink = false } = {}) {
  const nav = showDashboardLink
    ? `<nav class="topbar-nav" aria-label="Views">
        <a class="nav-tab" href="/">Overview</a>
        <a class="nav-tab active" href="/flow" aria-current="page">Flow</a>
      </nav>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} — ${project}</title>
  <link rel="stylesheet" href="/assets/flow.css">
  <script src="/assets/flow.js" defer></script>
</head>
<body>
  <header class="topbar">
    <div class="topbar-left">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true"></span>
        <h1 class="brand-name">${title}</h1>
      </div>
      ${nav}
      <span class="project-pill mono" title="Watched project">${project}</span>
      <span class="live-pill" id="live-status" role="status" aria-live="polite">
        <span class="live-dot" aria-hidden="true"></span>
        <span id="live-label">Connecting…</span>
      </span>
    </div>
    <div class="topbar-stats" id="stats-bar" aria-label="Step counters"></div>
    <div class="topbar-actions">
      <button type="button" class="btn-chip" id="btn-visuals" aria-expanded="false" title="Explore all moskills visual tools (Dashboard, Playgrounds, Diagrams, Design System, Visual Gates)">Visuals</button>
      <button type="button" class="btn-chip" id="btn-sample" aria-pressed="false" title="Toggle read-only sample workflow">Sample</button>
      <button type="button" class="btn-chip" id="btn-clear" title="Clear .moskills/trace.jsonl">Clear</button>
      <button type="button" class="btn-chip" id="theme-toggle" title="Toggle light or dark theme">Theme</button>
    </div>
  </header>

  <section class="toolbar" aria-label="Flow filters and canvas controls">
    <div class="filter-group" role="group" aria-label="Filter by source">
      <button type="button" class="filter-pill active" data-filter="all">All</button>
      <button type="button" class="filter-pill" data-filter="agent">Agent</button>
      <button type="button" class="filter-pill" data-filter="moskills">moskills</button>
      <button type="button" class="filter-pill" data-filter="attention">Blocked / Warn</button>
    </div>

    <label class="select-wrap">
      <span class="sr-only">Session filter</span>
      <select id="session-select" aria-label="Filter by session">
        <option value="all">All sessions</option>
      </select>
    </label>

    <label class="search-wrap">
      <span class="sr-only">Search steps</span>
      <input id="search-input" type="search" placeholder="Search what, where, why…" autocomplete="off">
    </label>

    <div class="canvas-controls">
      <label class="toggle-label" title="Automatically pan to newly arriving steps">
        <input type="checkbox" id="follow-toggle" checked>
        <span>Follow live</span>
      </label>
      <button type="button" class="icon-btn" id="reset-layout" title="Reset manually dragged nodes">Reset layout</button>
    </div>
  </section>

  <main class="workspace">
    <div class="canvas-viewport" id="viewport" tabindex="0" aria-label="Interactive workflow canvas. Scroll or pinch to zoom, drag or Space+drag to pan, click a node to inspect.">
      <div class="canvas-world" id="world">
        <div class="lanes-layer" id="lanes-layer"></div>
        <svg class="edges-layer" id="edges-layer" aria-hidden="true"></svg>
        <div class="nodes-layer" id="nodes-layer"></div>
      </div>

      <div class="empty-state" id="empty-state" hidden>
        <div class="empty-card">
          <div class="empty-icon" aria-hidden="true">⟡</div>
          <h2>Waiting for agent &amp; moskills steps</h2>
          <p>Every agent turn, tool call, skill, hook, gate and run-state proof streams here live with its <strong>Where</strong>, <strong>When</strong>, <strong>Why</strong> and <strong>What</strong>.</p>
          <p class="empty-cmd mono">moskills trace demo</p>
          <div class="empty-actions">
            <button type="button" class="btn-primary" id="empty-preview-btn">Preview sample workflow</button>
          </div>
        </div>
      </div>

      <div class="legend" aria-label="Node categories">
        <span class="legend-item"><span class="swatch cat-agent"></span>Agent</span>
        <span class="legend-item"><span class="swatch cat-skill"></span>Skill</span>
        <span class="legend-item"><span class="swatch cat-hook"></span>Hook</span>
        <span class="legend-item"><span class="swatch cat-gate"></span>Gate</span>
        <span class="legend-item"><span class="swatch cat-run-state"></span>Run-state</span>
      </div>

      <div class="zoom-dock" role="group" aria-label="Canvas zoom controls">
        <button type="button" class="zoom-btn" id="zoom-out" aria-label="Zoom out" title="Zoom out (-)">−</button>
        <button type="button" class="zoom-readout mono" id="zoom-readout" title="Reset zoom to 100% (0)">100%</button>
        <button type="button" class="zoom-btn" id="zoom-in" aria-label="Zoom in" title="Zoom in (+)">+</button>
        <span class="zoom-sep" aria-hidden="true"></span>
        <button type="button" class="zoom-btn zoom-btn-wide" id="zoom-fit" title="Fit workflow to screen (F)">Fit</button>
      </div>
    </div>

    <aside class="inspector" id="visuals-drawer" aria-label="moskills Visual Suite" hidden>
      <div class="inspector-head">
        <div class="inspector-head-title">
          <span class="cat-badge cat-skill">Suite</span>
          <h2>moskills Visual Tools</h2>
        </div>
        <button type="button" class="icon-btn" id="visuals-close" aria-label="Close visual tools">✕</button>
      </div>
      <div class="inspector-body" id="visuals-body">
        <p class="muted">Loading visual tools…</p>
      </div>
    </aside>

    <aside class="inspector" id="inspector" aria-label="Step inspector" hidden>
      <div class="inspector-head">
        <div class="inspector-head-title">
          <span class="cat-badge" id="insp-category"></span>
          <h2 id="insp-title">Step details</h2>
        </div>
        <button type="button" class="icon-btn" id="insp-close" aria-label="Close inspector">✕</button>
      </div>
      <div class="inspector-body" id="insp-body"></div>
    </aside>
  </main>

  <div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
</body>
</html>`;
}

const FLOW_CSS = `
:root {
  --bg: #f4f5f7;
  --grid-dot: #d0d4dc;
  --surface: #ffffff;
  --surface-2: #f1f2f5;
  --border: #dfe2e8;
  --control-border: #8a8f9a;
  --text: #16181d;
  --muted: #5c6270;
  --accent: #c2410c;
  --accent-ink: #ffffff;
  --ok: #047857;
  --ok-bg: rgba(4, 120, 87, 0.11);
  --warn: #b45309;
  --warn-bg: rgba(180, 83, 9, 0.12);
  --err: #b91c1c;
  --err-bg: rgba(185, 28, 28, 0.12);
  --info: #1d4ed8;
  --info-bg: rgba(29, 78, 216, 0.11);
  --cat-agent: #2563eb;
  --cat-skill: #7c3aed;
  --cat-hook: #0d9488;
  --cat-gate: #d97706;
  --cat-run-state: #047857;
  --cat-git: #c2410c;
  --edge: #9aa2b1;
  --edge-trigger: #d97706;
  --shadow: 0 2px 8px rgba(15, 23, 42, 0.08), 0 1px 2px rgba(15, 23, 42, 0.05);
  --shadow-selected: 0 0 0 2px var(--accent), 0 8px 20px rgba(15, 23, 42, 0.14);
  --lane-bg: rgba(255, 255, 255, 0.55);
  --font: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #0c0d11;
    --grid-dot: #232632;
    --surface: #14161d;
    --surface-2: #1c1f29;
    --border: #272b38;
    --control-border: #5b6275;
    --text: #f1f3f8;
    --muted: #939aac;
    --accent: #f97316;
    --accent-ink: #0c0d11;
    --ok: #10b981;
    --ok-bg: rgba(16, 185, 129, 0.16);
    --warn: #f59e0b;
    --warn-bg: rgba(245, 158, 11, 0.16);
    --err: #f87171;
    --err-bg: rgba(248, 113, 113, 0.16);
    --info: #60a5fa;
    --info-bg: rgba(96, 165, 250, 0.16);
    --cat-agent: #3b82f6;
    --cat-skill: #a78bfa;
    --cat-hook: #2dd4bf;
    --cat-gate: #f59e0b;
    --cat-run-state: #10b981;
    --cat-git: #fb923c;
    --edge: #4e566b;
    --edge-trigger: #f59e0b;
    --shadow: 0 4px 14px rgba(0, 0, 0, 0.42);
    --shadow-selected: 0 0 0 2px var(--accent), 0 10px 24px rgba(0, 0, 0, 0.55);
    --lane-bg: rgba(20, 22, 29, 0.55);
    color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --bg: #0c0d11;
  --grid-dot: #232632;
  --surface: #14161d;
  --surface-2: #1c1f29;
  --border: #272b38;
  --control-border: #5b6275;
  --text: #f1f3f8;
  --muted: #939aac;
  --accent: #f97316;
  --accent-ink: #0c0d11;
  --ok: #10b981;
  --ok-bg: rgba(16, 185, 129, 0.16);
  --warn: #f59e0b;
  --warn-bg: rgba(245, 158, 11, 0.16);
  --err: #f87171;
  --err-bg: rgba(248, 113, 113, 0.16);
  --info: #60a5fa;
  --info-bg: rgba(96, 165, 250, 0.16);
  --cat-agent: #3b82f6;
  --cat-skill: #a78bfa;
  --cat-hook: #2dd4bf;
  --cat-gate: #f59e0b;
  --cat-run-state: #10b981;
  --cat-git: #fb923c;
  --edge: #4e566b;
  --edge-trigger: #f59e0b;
  --shadow: 0 4px 14px rgba(0, 0, 0, 0.42);
  --shadow-selected: 0 0 0 2px var(--accent), 0 10px 24px rgba(0, 0, 0, 0.55);
  --lane-bg: rgba(20, 22, 29, 0.55);
  color-scheme: dark;
}

* { box-sizing: border-box; }
html, body {
  margin: 0; height: 100%; overflow: hidden;
  background: var(--bg); color: var(--text);
  font: 13.5px/1.45 var(--font);
}
body { display: flex; flex-direction: column; }
code, pre, .mono { font-family: var(--mono); }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* Topbar */
.topbar {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  min-height: 50px; padding: 6px 14px;
  background: var(--surface); border-bottom: 1px solid var(--border);
  flex-shrink: 0; z-index: 10;
}
.topbar-left { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.brand-mark { width: 10px; height: 10px; border-radius: 3px; background: var(--accent); }
.brand-name { margin: 0; font-size: 0.98rem; font-weight: 650; letter-spacing: -0.02em; }
.topbar-nav { display: flex; gap: 4px; padding: 2px; background: var(--surface-2); border-radius: 8px; border: 1px solid var(--border); }
.nav-tab {
  text-decoration: none; color: var(--muted); padding: 3px 10px; border-radius: 6px;
  font-size: 0.84rem; font-weight: 500;
}
.nav-tab:hover { color: var(--text); }
.nav-tab.active { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }
.project-pill {
  font-size: 0.78rem; padding: 2px 8px; border-radius: 6px;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--muted);
}
.live-pill {
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 0.78rem; font-weight: 600; padding: 2px 9px; border-radius: 999px;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--muted);
}
.live-dot { width: 7px; height: 7px; border-radius: 999px; background: var(--muted); }
.live-pill.connected { color: var(--ok); border-color: var(--ok); background: var(--ok-bg); }
.live-pill.connected .live-dot { background: var(--ok); animation: pulse 2s infinite; }
.live-pill.sample { color: var(--info); border-color: var(--info); background: var(--info-bg); }
.live-pill.sample .live-dot { background: var(--info); }
.live-pill.reconnecting { color: var(--warn); border-color: var(--warn); background: var(--warn-bg); }
.live-pill.reconnecting .live-dot { background: var(--warn); }

.topbar-stats { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.stat-chip {
  font-size: 0.78rem; padding: 2px 8px; border-radius: 999px;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--muted);
  white-space: nowrap;
}
.stat-chip strong { color: var(--text); }
.stat-chip.stat-err { border-color: var(--err); color: var(--err); background: var(--err-bg); }
.stat-chip.stat-err strong { color: var(--err); }

.topbar-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.btn-chip, .icon-btn {
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  border-radius: 7px; min-height: 30px; padding: 4px 10px; font: inherit; font-size: 0.82rem;
  font-weight: 500; cursor: pointer;
}
.btn-chip:hover, .icon-btn:hover { background: var(--border); }
.btn-chip[aria-pressed="true"] { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.btn-primary {
  border: 1px solid var(--accent); background: var(--accent); color: var(--accent-ink);
  border-radius: 8px; padding: 8px 14px; font: inherit; font-weight: 600; cursor: pointer;
}
.btn-primary:hover { filter: brightness(1.06); }

/* Toolbar */
.toolbar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 7px 14px; background: var(--surface); border-bottom: 1px solid var(--border);
  flex-shrink: 0; z-index: 9;
}
.filter-group { display: flex; gap: 4px; }
.filter-pill {
  border: 1px solid var(--border); background: transparent; color: var(--muted);
  border-radius: 999px; padding: 4px 11px; font: inherit; font-size: 0.8rem; font-weight: 500; cursor: pointer;
}
.filter-pill:hover { color: var(--text); background: var(--surface-2); }
.filter-pill.active { background: var(--text); color: var(--surface); border-color: var(--text); }
.select-wrap select, .search-wrap input {
  border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
  border-radius: 7px; min-height: 30px; padding: 4px 9px; font: inherit; font-size: 0.82rem;
}
.search-wrap { flex: 1; min-width: 150px; max-width: 280px; }
.search-wrap input { width: 100%; }
.canvas-controls { display: flex; align-items: center; gap: 10px; margin-left: auto; }
.toggle-label { display: inline-flex; align-items: center; gap: 5px; font-size: 0.8rem; color: var(--muted); cursor: pointer; user-select: none; }

/* Workspace & Canvas */
.workspace { position: relative; flex: 1; display: flex; min-height: 0; overflow: hidden; }
.canvas-viewport {
  position: relative; flex: 1; overflow: hidden; cursor: grab; user-select: none;
  touch-action: none; overscroll-behavior: none;
  background-color: var(--bg);
  background-image: radial-gradient(var(--grid-dot) 1.25px, transparent 1.25px);
  background-size: 24px 24px;
}
.canvas-viewport.space-pan { cursor: grab; }
.canvas-viewport.space-pan .node-card { pointer-events: none; }
.canvas-viewport.panning, .canvas-viewport.space-pan.panning { cursor: grabbing; }
.canvas-world {
  position: absolute; top: 0; left: 0; transform-origin: 0 0;
  will-change: transform;
}

/* Floating n8n-style zoom dock */
.zoom-dock {
  position: absolute; right: 14px; bottom: 14px; z-index: 6;
  display: inline-flex; align-items: center; gap: 2px;
  padding: 4px; border-radius: 10px;
  background: var(--surface); border: 1px solid var(--border); box-shadow: var(--shadow);
}
.zoom-btn, .zoom-readout {
  border: 0; background: transparent; color: var(--text);
  border-radius: 7px; min-height: 30px; min-width: 30px; padding: 0 7px;
  font: inherit; font-size: 0.84rem; font-weight: 600; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center;
}
.zoom-readout { min-width: 52px; font-size: 0.78rem; color: var(--muted); font-weight: 600; }
.zoom-btn-wide { padding: 0 10px; font-size: 0.8rem; }
.zoom-btn:hover:not(:disabled), .zoom-readout:hover { background: var(--surface-2); color: var(--text); }
.zoom-btn:disabled { opacity: 0.38; cursor: not-allowed; }
.zoom-sep { width: 1px; height: 18px; background: var(--border); margin: 0 3px; }
.lanes-layer, .edges-layer, .nodes-layer { position: absolute; top: 0; left: 0; }
.edges-layer { overflow: visible; pointer-events: none; width: 1px; height: 1px; }

/* Swimlanes */
.lane-band {
  position: absolute; left: 24px; border-radius: 14px;
  background: var(--lane-bg); border: 1px dashed var(--border);
  pointer-events: none;
}
.lane-label {
  position: absolute; top: 8px; left: 14px;
  display: inline-flex; align-items: center; gap: 8px;
  font-size: 0.74rem; font-weight: 600; color: var(--muted);
  text-transform: uppercase; letter-spacing: 0.04em;
}
.lane-host {
  font-family: var(--mono); text-transform: none; letter-spacing: 0;
  padding: 1px 6px; border-radius: 5px; background: var(--surface-2); border: 1px solid var(--border);
}

/* SVG Edges */
.edge-path {
  fill: none; stroke: var(--edge); stroke-width: 2.2;
  transition: stroke 0.15s ease, opacity 0.15s ease;
}
.edge-path.edge-trigger { stroke: var(--edge-trigger); stroke-width: 2.2; stroke-dasharray: 5 4; }
.edge-path.edge-blocked, .edge-path.edge-failed { stroke: var(--err); }
.edge-path.edge-ok.edge-trigger { stroke: var(--ok); }
.edge-path.edge-running { stroke: var(--info); stroke-dasharray: 6 4; animation: flowDash 0.8s linear infinite; }
.edge-path.dimmed { opacity: 0.2; }
.edge-label-bg { fill: var(--surface); stroke: var(--border); stroke-width: 1; rx: 5; }
.edge-label-text {
  fill: var(--muted); font-family: var(--mono); font-size: 10px; font-weight: 600;
  text-anchor: middle; dominant-baseline: central;
}

/* n8n-style Node Cards */
.node-card {
  position: absolute; width: 272px; min-height: 118px;
  background: var(--surface); border: 1px solid var(--border);
  border-left: 4px solid var(--cat-agent);
  border-radius: 11px; padding: 9px 11px 9px 12px;
  box-shadow: var(--shadow); cursor: pointer;
  display: flex; flex-direction: column; gap: 5px;
  transition: box-shadow 0.14s ease, opacity 0.14s ease, border-color 0.14s ease;
}
.node-card:hover { border-color: var(--control-border); }
.node-card.selected { box-shadow: var(--shadow-selected); z-index: 4; }
.node-card.dimmed { opacity: 0.24; }
.node-card.cat-agent { border-left-color: var(--cat-agent); }
.node-card.cat-skill { border-left-color: var(--cat-skill); }
.node-card.cat-hook { border-left-color: var(--cat-hook); }
.node-card.cat-gate { border-left-color: var(--cat-gate); }
.node-card.cat-run-state { border-left-color: var(--cat-run-state); }
.node-card.cat-git { border-left-color: var(--cat-git); }
.node-card.cat-moskills { border-left-color: var(--accent); }
.node-card.st-blocked, .node-card.st-failed { border-left-color: var(--err); }
.node-card.st-running { box-shadow: 0 0 0 2px var(--info), var(--shadow); }

/* n8n connection ports */
.port {
  position: absolute; width: 10px; height: 10px; border-radius: 999px;
  background: var(--surface); border: 2px solid var(--edge);
  pointer-events: none;
}
.port-in { left: -7px; top: 50%; transform: translateY(-50%); }
.port-out { right: -6px; top: 50%; transform: translateY(-50%); }
.port-trigger { bottom: -6px; left: 26px; border-color: var(--edge-trigger); }
.node-card.selected .port { border-color: var(--accent); }

.node-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.node-top-left { display: flex; align-items: center; gap: 5px; min-width: 0; }
.node-icon {
  width: 20px; height: 20px; border-radius: 6px; flex-shrink: 0;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: 11px; font-weight: 700; color: #fff;
}
.cat-agent .node-icon { background: var(--cat-agent); }
.cat-skill .node-icon { background: var(--cat-skill); }
.cat-hook .node-icon { background: var(--cat-hook); }
.cat-gate .node-icon { background: var(--cat-gate); }
.cat-run-state .node-icon { background: var(--cat-run-state); }
.cat-git .node-icon { background: var(--cat-git); }
.cat-moskills .node-icon { background: var(--accent); }

.cat-tag {
  font-size: 0.68rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
  color: var(--muted);
}
.status-pill {
  font-size: 0.68rem; font-weight: 700; padding: 1px 6px; border-radius: 999px;
  white-space: nowrap; flex-shrink: 0;
}
.status-ok { color: var(--ok); background: var(--ok-bg); }
.status-warn { color: var(--warn); background: var(--warn-bg); }
.status-blocked, .status-failed { color: var(--err); background: var(--err-bg); }
.status-running { color: var(--info); background: var(--info-bg); }
.status-info { color: var(--muted); background: var(--surface-2); }

.node-title {
  font-size: 0.85rem; font-weight: 650; color: var(--text);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.node-meta-row {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  font-size: 0.72rem; color: var(--muted);
}
.where-chip {
  font-family: var(--mono); font-size: 0.7rem;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  max-width: 170px;
}
.when-chip { font-family: var(--mono); font-size: 0.7rem; white-space: nowrap; flex-shrink: 0; }
.node-why {
  font-size: 0.72rem; color: var(--muted);
  background: var(--surface-2); border-radius: 6px; padding: 3px 7px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.node-why strong { color: var(--text); font-weight: 600; }

/* Legend */
.legend {
  position: absolute; left: 14px; bottom: 14px; z-index: 5;
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 5px 10px; border-radius: 9px;
  background: var(--surface); border: 1px solid var(--border); box-shadow: var(--shadow);
  font-size: 0.74rem; color: var(--muted);
}
.legend-item { display: inline-flex; align-items: center; gap: 5px; }
.swatch { width: 9px; height: 9px; border-radius: 3px; }
.swatch.cat-agent { background: var(--cat-agent); }
.swatch.cat-skill { background: var(--cat-skill); }
.swatch.cat-hook { background: var(--cat-hook); }
.swatch.cat-gate { background: var(--cat-gate); }
.swatch.cat-run-state { background: var(--cat-run-state); }

/* Empty State */
.empty-state {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  padding: 20px; pointer-events: none; z-index: 4;
}
.empty-state[hidden] { display: none; }
.empty-card {
  pointer-events: auto; max-width: 440px; text-align: center;
  background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
  padding: 24px 26px; box-shadow: var(--shadow);
}
.empty-icon { font-size: 28px; color: var(--accent); margin-bottom: 6px; }
.empty-card h2 { margin: 0 0 8px; font-size: 1.05rem; }
.empty-card p { margin: 0 0 12px; color: var(--muted); }
.empty-cmd {
  display: inline-block; padding: 5px 10px; border-radius: 6px;
  background: var(--surface-2); border: 1px solid var(--border); color: var(--text);
  font-size: 0.82rem; margin-bottom: 14px;
}

/* Inspector Drawer */
.inspector {
  width: 390px; max-width: 100%; flex-shrink: 0;
  background: var(--surface); border-left: 1px solid var(--border);
  display: flex; flex-direction: column; min-height: 0; z-index: 8;
}
.inspector[hidden] { display: none; }
.inspector-head {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 12px 14px; border-bottom: 1px solid var(--border);
}
.inspector-head-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.inspector-head-title h2 {
  margin: 0; font-size: 0.94rem; font-weight: 650;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.cat-badge {
  font-size: 0.7rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em;
  padding: 2px 7px; border-radius: 6px; color: #fff; flex-shrink: 0;
}
.cat-badge.cat-agent { background: var(--cat-agent); }
.cat-badge.cat-skill { background: var(--cat-skill); }
.cat-badge.cat-hook { background: var(--cat-hook); }
.cat-badge.cat-gate { background: var(--cat-gate); }
.cat-badge.cat-run-state { background: var(--cat-run-state); }
.cat-badge.cat-git { background: var(--cat-git); }
.cat-badge.cat-moskills { background: var(--accent); }

.inspector-body { overflow-y: auto; padding: 12px 14px 20px; display: flex; flex-direction: column; gap: 12px; }
.w-section {
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: 10px; padding: 10px 12px;
}
.w-heading {
  margin: 0 0 8px; font-size: 0.74rem; font-weight: 750; text-transform: uppercase;
  letter-spacing: 0.06em; color: var(--accent);
}
.kv-grid { display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 5px 10px; font-size: 0.8rem; }
.kv-k { color: var(--muted); font-weight: 500; }
.kv-v { color: var(--text); word-break: break-word; }
.code-block {
  margin: 8px 0 0; padding: 8px 10px; border-radius: 7px;
  background: var(--surface); border: 1px solid var(--border);
  font-family: var(--mono); font-size: 0.75rem; line-height: 1.45;
  white-space: pre-wrap; word-break: break-word; max-height: 180px; overflow: auto;
}
.jump-list { display: flex; flex-direction: column; gap: 5px; margin-top: 6px; }
.jump-btn {
  text-align: left; border: 1px solid var(--border); background: var(--surface); color: var(--text);
  border-radius: 7px; padding: 6px 9px; font: inherit; font-size: 0.78rem; cursor: pointer;
}
.jump-btn:hover { border-color: var(--accent); }
.visual-card {
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;
}
.visual-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.visual-name { margin: 0; font-size: 0.86rem; font-weight: 650; }
.visual-desc { margin: 0; font-size: 0.78rem; color: var(--muted); }
.visual-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.visual-cmd {
  font-family: var(--mono); font-size: 0.74rem; padding: 2px 7px; border-radius: 6px;
  background: var(--surface); border: 1px solid var(--border); color: var(--text);
}
.visual-link {
  font-size: 0.78rem; font-weight: 600; color: var(--accent); text-decoration: none;
}
.visual-link:hover { text-decoration: underline; }
.visual-items { display: flex; flex-direction: column; gap: 4px; margin-top: 2px; }
.visual-item {
  font-size: 0.76rem; padding: 4px 8px; border-radius: 6px;
  background: var(--surface); border: 1px solid var(--border);
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
}

.toast {
  position: fixed; right: 16px; bottom: 16px; z-index: 20;
  padding: 9px 13px; border-radius: 9px;
  background: var(--text); color: var(--surface); font-size: 0.82rem; font-weight: 500;
  box-shadow: var(--shadow);
}

@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
@keyframes flowDash { to { stroke-dashoffset: -20; } }
@media (prefers-reduced-motion: reduce) {
  .live-pill.connected .live-dot, .edge-path.edge-running { animation: none; }
}
@media (max-width: 860px) {
  .topbar-stats { display: none; }
  .inspector { position: absolute; inset: 0 0 0 auto; width: min(390px, 100%); box-shadow: var(--shadow); }
}
`;

const FLOW_JS = `(() => {
  'use strict';

  const THEME_KEY = 'moskills-theme';
  const viewport = document.getElementById('viewport');
  const world = document.getElementById('world');
  const lanesLayer = document.getElementById('lanes-layer');
  const edgesLayer = document.getElementById('edges-layer');
  const nodesLayer = document.getElementById('nodes-layer');
  const emptyState = document.getElementById('empty-state');
  const liveStatus = document.getElementById('live-status');
  const liveLabel = document.getElementById('live-label');
  const statsBar = document.getElementById('stats-bar');
  const sessionSelect = document.getElementById('session-select');
  const searchInput = document.getElementById('search-input');
  const followToggle = document.getElementById('follow-toggle');
  const zoomReadout = document.getElementById('zoom-readout');
  const inspector = document.getElementById('inspector');
  const inspCategory = document.getElementById('insp-category');
  const inspTitle = document.getElementById('insp-title');
  const inspBody = document.getElementById('insp-body');
  const btnVisuals = document.getElementById('btn-visuals');
  const visualsDrawer = document.getElementById('visuals-drawer');
  const visualsBody = document.getElementById('visuals-body');
  const btnSample = document.getElementById('btn-sample');
  const toastEl = document.getElementById('toast');

  const CAT_ICON = {
    agent: 'A',
    skill: 'S',
    hook: 'H',
    gate: 'G',
    'run-state': 'R',
    git: 'g',
    moskills: 'M',
  };
  const VALID_CATS = new Set(Object.keys(CAT_ICON));
  const STATUS_TEXT = {
    ok: 'OK',
    running: 'Running',
    warn: 'Warn',
    blocked: 'Blocked',
    failed: 'Failed',
    info: 'Info',
  };
  const VALID_STATUSES = new Set(Object.keys(STATUS_TEXT));
  const VALID_EDGE_KINDS = new Set(['sequence', 'trigger', 'root']);

  function safeCat(v) { return VALID_CATS.has(v) ? v : 'agent'; }
  function safeStatus(v) { return VALID_STATUSES.has(v) ? v : 'info'; }
  function safeEdgeKind(v) { return VALID_EDGE_KINDS.has(v) ? v : 'sequence'; }

  let state = {
    graph: { nodes: [], edges: [], lanes: [], sessions: [], stats: {} },
    filter: 'all',
    session: 'all',
    search: '',
    selectedId: null,
    sampleMode: false,
    userPos: new Map(),
    cam: { x: 24, y: 24, scale: 1 },
    hasFittedOnce: false,
    lastTailId: null,
  };

  function esc(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
  }

  // Theme sync with moskills dashboard
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === 'light' || savedTheme === 'dark') document.documentElement.dataset.theme = savedTheme;
  document.getElementById('theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.dataset.theme;
    const prefersDark = matchMedia('(prefers-color-scheme: dark)').matches;
    const next = cur ? (cur === 'dark' ? 'light' : 'dark') : (prefersDark ? 'light' : 'dark');
    document.documentElement.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
  });

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms)) return '';
    if (ms < 1000) return Math.round(ms) + 'ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
    return (ms / 60000).toFixed(1) + 'm';
  }

  const MIN_ZOOM = 0.15;
  const MAX_ZOOM = 3.0;
  const ZOOM_STOPS = [0.15, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0];
  const zoomInBtn = document.getElementById('zoom-in');
  const zoomOutBtn = document.getElementById('zoom-out');
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  let camRaf = 0;
  let camAnimRaf = 0;

  function clampScale(s) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s));
  }

  function cancelCamAnimation() {
    if (camAnimRaf) {
      cancelAnimationFrame(camAnimRaf);
      camAnimRaf = 0;
    }
  }

  function paintTransformNow() {
    camRaf = 0;
    const { x, y, scale } = state.cam;
    world.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) scale(' + scale.toFixed(4) + ')';
    // Adaptive world-locked dotted grid: stays crisp and never drifts at extreme zoom levels.
    let grid = 24 * scale;
    while (grid < 14) grid *= 2;
    while (grid > 48) grid /= 2;
    const gx = ((x % grid) + grid) % grid;
    const gy = ((y % grid) + grid) % grid;
    viewport.style.backgroundSize = grid.toFixed(2) + 'px ' + grid.toFixed(2) + 'px';
    viewport.style.backgroundPosition = gx.toFixed(2) + 'px ' + gy.toFixed(2) + 'px';
    zoomReadout.textContent = Math.round(scale * 100) + '%';
    if (zoomInBtn) zoomInBtn.disabled = scale >= MAX_ZOOM - 0.001;
    if (zoomOutBtn) zoomOutBtn.disabled = scale <= MIN_ZOOM + 0.001;
  }

  function applyTransform(immediate = false) {
    if (immediate) {
      if (camRaf) { cancelAnimationFrame(camRaf); camRaf = 0; }
      paintTransformNow();
      return;
    }
    if (!camRaf) camRaf = requestAnimationFrame(paintTransformNow);
  }

  function animateCamTo(target, durationMs = 180) {
    cancelCamAnimation();
    const goal = { x: target.x, y: target.y, scale: clampScale(target.scale) };
    if (reducedMotion() || durationMs <= 0) {
      state.cam = goal;
      applyTransform(true);
      return;
    }
    const start = { ...state.cam };
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const ease = 1 - Math.pow(1 - p, 3);
      state.cam.x = start.x + (goal.x - start.x) * ease;
      state.cam.y = start.y + (goal.y - start.y) * ease;
      state.cam.scale = start.scale + (goal.scale - start.scale) * ease;
      paintTransformNow();
      if (p < 1) camAnimRaf = requestAnimationFrame(step);
      else camAnimRaf = 0;
    };
    camAnimRaf = requestAnimationFrame(step);
  }

  function zoomAt(clientX, clientY, targetScale, { animate = false } = {}) {
    const rect = viewport.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    const nextScale = clampScale(targetScale);
    const ratio = nextScale / state.cam.scale;
    const nextX = mx - (mx - state.cam.x) * ratio;
    const nextY = my - (my - state.cam.y) * ratio;
    if (animate) {
      animateCamTo({ x: nextX, y: nextY, scale: nextScale }, 160);
    } else {
      cancelCamAnimation();
      state.cam.x = nextX;
      state.cam.y = nextY;
      state.cam.scale = nextScale;
      applyTransform();
    }
  }

  function zoomAtCenter(targetScale, { animate = true } = {}) {
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, targetScale, { animate });
  }

  function nextZoomStop(dir) {
    const cur = state.cam.scale;
    if (dir > 0) {
      return ZOOM_STOPS.find((s) => s > cur + 0.015) || MAX_ZOOM;
    }
    for (let i = ZOOM_STOPS.length - 1; i >= 0; i--) {
      if (ZOOM_STOPS[i] < cur - 0.015) return ZOOM_STOPS[i];
    }
    return MIN_ZOOM;
  }

  function nodePos(node) {
    const custom = state.userPos.get(node.id);
    return custom ? { x: custom.x, y: custom.y } : { x: node.x, y: node.y };
  }

  function matchesFilter(node) {
    if (state.session !== 'all' && node.laneSession !== state.session && node.sessionId !== state.session) return false;
    if (state.filter === 'agent' && node.category !== 'agent') return false;
    if (state.filter === 'moskills' && node.category === 'agent') return false;
    if (state.filter === 'attention' && !['blocked', 'failed', 'warn'].includes(node.status)) return false;
    if (state.search) {
      const q = state.search.toLowerCase();
      const hay = [
        node.category, node.kind, node.status,
        node.what?.title, node.what?.action, node.what?.summary,
        node.where?.host, node.where?.agent, node.where?.command, (node.where?.files || []).join(' '),
        node.why?.trigger, node.why?.reason, (node.why?.ruleIds || []).join(' '),
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function updateSessionOptions(sessions) {
    const prev = state.session;
    const opts = ['<option value="all">All sessions (' + sessions.length + ')</option>']
      .concat(sessions.map((s) => '<option value="' + esc(s) + '">' + esc(s) + '</option>'));
    sessionSelect.innerHTML = opts.join('');
    sessionSelect.value = sessions.includes(prev) ? prev : 'all';
    state.session = sessionSelect.value;
  }

  function renderStats(stats) {
    const chips = [
      '<span class="stat-chip"><strong>' + (stats.total || 0) + '</strong> steps</span>',
      '<span class="stat-chip"><strong>' + (stats.agent || 0) + '</strong> agent</span>',
      '<span class="stat-chip"><strong>' + (stats.moskills || 0) + '</strong> moskills</span>',
    ];
    if ((stats.blocked || 0) > 0) {
      chips.push('<span class="stat-chip stat-err"><strong>' + stats.blocked + '</strong> blocked/failed</span>');
    }
    statsBar.innerHTML = chips.join('');
  }

  function renderEdges() {
    const { nodes, edges } = state.graph;
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const activeSet = new Set(nodes.filter(matchesFilter).map((n) => n.id));
    const parts = [];

    for (const e of edges) {
      const src = byId.get(e.from);
      const dst = byId.get(e.to);
      if (!src || !dst) continue;
      const sp = nodePos(src);
      const dp = nodePos(dst);
      const dimmed = !activeSet.has(src.id) || !activeSet.has(dst.id);

      let d;
      let labelX;
      let labelY;
      if (e.kind === 'trigger') {
        // Branch downward from source trigger port into target left input port (n8n branch feel)
        const x1 = sp.x + 31;
        const y1 = sp.y + src.h;
        const x2 = dp.x;
        const y2 = dp.y + dst.h / 2;
        const midY = y1 + Math.max(24, (y2 - y1) * 0.55);
        d = 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + midY + ', ' + (x2 - 42) + ' ' + y2 + ', ' + x2 + ' ' + y2;
        labelX = (x1 + x2) / 2 - 4;
        labelY = y2 - 14;
      } else {
        // Horizontal n8n cubic Bezier from right output port to left input port
        const x1 = sp.x + src.w;
        const y1 = sp.y + src.h / 2;
        const x2 = dp.x;
        const y2 = dp.y + dst.h / 2;
        const dx = Math.max(40, Math.abs(x2 - x1) * 0.48);
        d = 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2;
      }

      const eKind = safeEdgeKind(e.kind);
      const eStatus = safeStatus(e.status);
      const cls = ['edge-path', 'edge-' + esc(eKind), 'edge-' + esc(eStatus), dimmed ? 'dimmed' : ''].filter(Boolean).join(' ');
      parts.push('<path class="' + cls + '" d="' + d + '"></path>');
      if (e.kind === 'trigger' && e.label && !dimmed) {
        const w = Math.min(110, Math.max(52, e.label.length * 6.4 + 14));
        parts.push(
          '<rect class="edge-label-bg" x="' + (labelX - w / 2) + '" y="' + (labelY - 9) + '" width="' + w + '" height="18"></rect>' +
          '<text class="edge-label-text" x="' + labelX + '" y="' + labelY + '">' + esc(e.label.slice(0, 16)) + '</text>'
        );
      }
    }
    edgesLayer.innerHTML = parts.join('');
  }

  function renderGraph() {
    const { nodes, lanes, sessions, stats } = state.graph;
    renderStats(stats || {});
    updateSessionOptions(sessions || []);

    const isEmpty = !nodes || nodes.length === 0;
    emptyState.hidden = !isEmpty;

    // Swimlane background bands
    let maxRight = 800;
    for (const n of nodes) {
      const p = nodePos(n);
      if (p.x + n.w + 80 > maxRight) maxRight = p.x + n.w + 80;
    }
    lanesLayer.innerHTML = (lanes || []).map((lane) => {
      if (state.session !== 'all' && lane.id !== state.session) return '';
      return '<div class="lane-band" style="top:' + lane.y + 'px;width:' + maxRight + 'px;height:' + lane.height + 'px">' +
        '<div class="lane-label"><span>' + esc(lane.id) + '</span>' +
        '<span class="lane-host">' + esc(lane.host) + '</span>' +
        '<span>' + lane.count + ' step' + (lane.count === 1 ? '' : 's') + '</span></div></div>';
    }).join('');

    // Node cards
    nodesLayer.innerHTML = nodes.map((n) => {
      const p = nodePos(n);
      const visible = matchesFilter(n);
      const selected = state.selectedId === n.id;
      const whereTarget = (n.where?.files && n.where.files[0]) || n.where?.command || n.where?.cwd || '';
      const whereLine = [n.where?.host, whereTarget].filter(Boolean).join(' · ');
      const whenBits = [formatTime(n.when?.startedAt || n.ts), formatDuration(n.when?.durationMs)].filter(Boolean).join(' · ');
      const whyLine = n.why?.reason || n.why?.trigger || '—';
      const hasBranches = Array.isArray(n.childIds) && n.childIds.length > 0;
      const cat = safeCat(n.category);
      const st = safeStatus(n.status);
      const cls = [
        'node-card',
        'cat-' + esc(cat),
        'st-' + esc(st),
        selected ? 'selected' : '',
        visible ? '' : 'dimmed',
      ].filter(Boolean).join(' ');

      return '<article class="' + cls + '" data-id="' + esc(n.id) + '" style="left:' + p.x + 'px;top:' + p.y + 'px" tabindex="0">' +
        '<span class="port port-in" aria-hidden="true"></span>' +
        '<span class="port port-out" aria-hidden="true"></span>' +
        (hasBranches ? '<span class="port port-trigger" aria-hidden="true"></span>' : '') +
        '<div class="node-top">' +
          '<div class="node-top-left">' +
            '<span class="node-icon" aria-hidden="true">' + esc(CAT_ICON[cat] || '•') + '</span>' +
            '<span class="cat-tag">' + esc(cat) + '</span>' +
          '</div>' +
          '<span class="status-pill status-' + esc(st) + '">' + esc(STATUS_TEXT[st] || st) + '</span>' +
        '</div>' +
        '<div class="node-title" title="' + esc(n.what?.title || '') + '">' + esc(n.what?.title || n.kind) + '</div>' +
        '<div class="node-meta-row">' +
          '<span class="where-chip" title="Where: ' + esc(whereLine) + '">' + esc(whereLine || 'local') + '</span>' +
          '<span class="when-chip" title="When: ' + esc(n.when?.startedAt || n.ts) + '">' + esc(whenBits) + '</span>' +
        '</div>' +
        '<div class="node-why" title="Why: ' + esc(whyLine) + '"><strong>Why:</strong> ' + esc(whyLine) + '</div>' +
      '</article>';
    }).join('');

    renderEdges();
    if (state.selectedId) renderInspector(state.selectedId);
  }

  function renderInspector(nodeId) {
    const nodes = state.graph.nodes || [];
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) {
      inspector.hidden = true;
      state.selectedId = null;
      return;
    }
    if (visualsDrawer && !visualsDrawer.hidden) {
      visualsDrawer.hidden = true;
      btnVisuals.setAttribute('aria-expanded', 'false');
    }
    inspector.hidden = false;
    const cat = safeCat(node.category);
    const st = safeStatus(node.status);
    inspCategory.className = 'cat-badge cat-' + cat;
    inspCategory.textContent = cat;
    inspTitle.textContent = node.what?.title || node.kind;

    const parent = node.parentId ? nodes.find((n) => n.id === node.parentId) : null;
    const children = (node.childIds || []).map((id) => nodes.find((n) => n.id === id)).filter(Boolean);
    const filesHtml = (node.where?.files || []).length
      ? node.where.files.map((f) => '<div class="mono">' + esc(f) + '</div>').join('')
      : '<span class="muted">none</span>';
    const rulesHtml = (node.why?.ruleIds || []).length
      ? node.why.ruleIds.map((r) => '<span class="project-pill mono">' + esc(r) + '</span>').join(' ')
      : '—';

    inspBody.innerHTML =
      '<div class="w-section">' +
        '<h3 class="w-heading">What</h3>' +
        '<div class="kv-grid">' +
          '<span class="kv-k">Status</span><span class="kv-v"><span class="status-pill status-' + esc(st) + '">' + esc(STATUS_TEXT[st] || st) + '</span></span>' +
          '<span class="kv-k">Action</span><span class="kv-v mono">' + esc(node.what?.action || node.kind) + '</span>' +
          '<span class="kv-k">Summary</span><span class="kv-v">' + esc(node.what?.summary || '—') + '</span>' +
        '</div>' +
        (node.what?.input ? '<pre class="code-block"><strong>Input:</strong>\\n' + esc(node.what.input) + '</pre>' : '') +
        (node.what?.output ? '<pre class="code-block"><strong>Output:</strong>\\n' + esc(node.what.output) + '</pre>' : '') +
      '</div>' +

      '<div class="w-section">' +
        '<h3 class="w-heading">Why</h3>' +
        '<div class="kv-grid">' +
          '<span class="kv-k">Trigger</span><span class="kv-v mono">' + esc(node.why?.trigger || '—') + '</span>' +
          '<span class="kv-k">Reason</span><span class="kv-v">' + esc(node.why?.reason || '—') + '</span>' +
          '<span class="kv-k">Rules</span><span class="kv-v">' + rulesHtml + '</span>' +
        '</div>' +
        (parent ? '<div class="jump-list"><button type="button" class="jump-btn" data-jump="' + esc(parent.id) + '">↑ Triggered from: <strong>' + esc(parent.what?.title || parent.id) + '</strong></button></div>' : '') +
        (children.length ? '<div class="jump-list">' + children.map((c) => '<button type="button" class="jump-btn" data-jump="' + esc(c.id) + '">↳ Triggered: <strong>' + esc(c.what?.title || c.id) + '</strong> (' + esc(c.status) + ')</button>').join('') + '</div>' : '') +
      '</div>' +

      '<div class="w-section">' +
        '<h3 class="w-heading">Where</h3>' +
        '<div class="kv-grid">' +
          '<span class="kv-k">Host</span><span class="kv-v mono">' + esc(node.where?.host || '—') + '</span>' +
          '<span class="kv-k">Agent</span><span class="kv-v mono">' + esc(node.where?.agent || 'main') + '</span>' +
          '<span class="kv-k">Session</span><span class="kv-v mono">' + esc(node.sessionId || '—') + '</span>' +
          '<span class="kv-k">CWD</span><span class="kv-v mono">' + esc(node.where?.cwd || '.') + '</span>' +
          (node.where?.runId ? '<span class="kv-k">Run / Task</span><span class="kv-v mono">' + esc(node.where.runId + (node.where.taskId ? ' · ' + node.where.taskId : '')) + '</span>' : '') +
          (node.where?.command ? '<span class="kv-k">Command</span><span class="kv-v mono">' + esc(node.where.command) + '</span>' : '') +
          '<span class="kv-k">Files</span><span class="kv-v">' + filesHtml + '</span>' +
        '</div>' +
      '</div>' +

      '<div class="w-section">' +
        '<h3 class="w-heading">When</h3>' +
        '<div class="kv-grid">' +
          '<span class="kv-k">Started</span><span class="kv-v mono">' + esc(node.when?.startedAt || node.ts || '—') + '</span>' +
          '<span class="kv-k">Ended</span><span class="kv-v mono">' + esc(node.when?.endedAt || (node.status === 'running' ? 'in progress…' : '—')) + '</span>' +
          '<span class="kv-k">Duration</span><span class="kv-v mono">' + esc(formatDuration(node.when?.durationMs) || '—') + '</span>' +
        '</div>' +
      '</div>';
  }

  function focusNode(nodeId, { targetScale = null, animate = true } = {}) {
    const node = (state.graph.nodes || []).find((n) => n.id === nodeId);
    if (!node) return;
    state.selectedId = node.id;
    renderGraph();
    const p = nodePos(node);
    const rect = viewport.getBoundingClientRect();
    const scale = clampScale(targetScale !== null ? targetScale : Math.max(state.cam.scale, 0.9));
    const goal = {
      x: rect.width / 2 - (p.x + node.w / 2) * scale,
      y: rect.height / 2 - (p.y + node.h / 2) * scale,
      scale,
    };
    if (animate) animateCamTo(goal, 200);
    else { state.cam = goal; applyTransform(true); }
  }

  function fitToView({ animate = false } = {}) {
    const nodes = (state.graph.nodes || []).filter(matchesFilter);
    if (!nodes.length) {
      if (animate) animateCamTo({ x: 24, y: 24, scale: 1 }, 180);
      else { state.cam = { x: 24, y: 24, scale: 1 }; applyTransform(true); }
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      const p = nodePos(n);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + n.w > maxX) maxX = p.x + n.w;
      if (p.y + n.h > maxY) maxY = p.y + n.h;
    }
    const rect = viewport.getBoundingClientRect();
    const pad = 64;
    const contentW = Math.max(300, maxX - minX);
    const contentH = Math.max(200, maxY - minY);
    const scale = Math.min(1.15, Math.max(MIN_ZOOM, Math.min((rect.width - pad * 2) / contentW, (rect.height - pad * 2) / contentH)));
    const goal = {
      scale,
      x: (rect.width - contentW * scale) / 2 - minX * scale,
      y: (rect.height - contentH * scale) / 2 - minY * scale,
    };
    if (animate) animateCamTo(goal, 200);
    else { state.cam = goal; applyTransform(true); }
  }

  function followLatest() {
    const visible = (state.graph.nodes || []).filter(matchesFilter);
    const list = visible.length ? visible : (state.graph.nodes || []);
    if (!list.length) return;
    const last = list[list.length - 1];
    const p = nodePos(last);
    const rect = viewport.getBoundingClientRect();
    animateCamTo({
      scale: state.cam.scale,
      x: Math.min(48, rect.width - (p.x + last.w + 90) * state.cam.scale),
      y: rect.height / 2 - (p.y + last.h / 2) * state.cam.scale,
    }, 220);
  }

  // Pan, multi-touch pinch-to-zoom, Space+drag, middle-click pan, and node dragging
  let dragMode = null;
  let dragNodeId = null;
  let dragStart = { x: 0, y: 0, origX: 0, origY: 0, moved: false };
  let spaceHeld = false;
  const activePointers = new Map();
  let pinchState = null;

  function pointerDistance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  viewport.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.empty-card, .legend, .zoom-dock')) return;
    cancelCamAnimation();
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Multi-touch pinch-to-zoom (2 pointers)
    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const rect = viewport.getBoundingClientRect();
      pinchState = {
        dist: Math.max(10, pointerDistance(pts[0], pts[1])),
        midX: (pts[0].x + pts[1].x) / 2 - rect.left,
        midY: (pts[0].y + pts[1].y) / 2 - rect.top,
        camX: state.cam.x,
        camY: state.cam.y,
        scale: state.cam.scale,
      };
      dragMode = 'pinch';
      dragNodeId = null;
      return;
    }

    const isPanButton = e.button === 1 || (e.button === 0 && spaceHeld);
    if (!isPanButton && e.button !== 0) return;

    const card = !isPanButton ? e.target.closest('.node-card') : null;
    if (card) {
      const id = card.dataset.id;
      const node = (state.graph.nodes || []).find((n) => n.id === id);
      if (!node) return;
      const p = nodePos(node);
      dragMode = 'node';
      dragNodeId = id;
      dragStart = { x: e.clientX, y: e.clientY, origX: p.x, origY: p.y, moved: false };
      viewport.setPointerCapture(e.pointerId);
      return;
    }
    dragMode = 'pan';
    viewport.classList.add('panning');
    dragStart = { x: e.clientX, y: e.clientY, origX: state.cam.x, origY: state.cam.y, moved: false };
    viewport.setPointerCapture(e.pointerId);
  });

  viewport.addEventListener('pointermove', (e) => {
    if (activePointers.has(e.pointerId)) {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (dragMode === 'pinch' && pinchState && activePointers.size >= 2) {
      const pts = Array.from(activePointers.values());
      const rect = viewport.getBoundingClientRect();
      const dist = Math.max(10, pointerDistance(pts[0], pts[1]));
      const midX = (pts[0].x + pts[1].x) / 2 - rect.left;
      const midY = (pts[0].y + pts[1].y) / 2 - rect.top;
      const nextScale = clampScale(pinchState.scale * (dist / pinchState.dist));
      const ratio = nextScale / pinchState.scale;
      state.cam.scale = nextScale;
      state.cam.x = midX - (pinchState.midX - pinchState.camX) * ratio;
      state.cam.y = midY - (pinchState.midY - pinchState.camY) * ratio;
      applyTransform();
      return;
    }
    if (!dragMode) return;
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragStart.moved = true;
    if (dragMode === 'pan') {
      state.cam.x = dragStart.origX + dx;
      state.cam.y = dragStart.origY + dy;
      applyTransform();
    } else if (dragMode === 'node' && dragNodeId) {
      const nx = dragStart.origX + dx / state.cam.scale;
      const ny = dragStart.origY + dy / state.cam.scale;
      state.userPos.set(dragNodeId, { x: nx, y: ny });
      const el = nodesLayer.querySelector('.node-card[data-id="' + CSS.escape(dragNodeId) + '"]');
      if (el) { el.style.left = nx + 'px'; el.style.top = ny + 'px'; }
      renderEdges();
    }
  });

  function endPointer(e) {
    activePointers.delete(e.pointerId);
    if (dragMode === 'pinch') {
      if (activePointers.size < 2) { pinchState = null; dragMode = null; }
      return;
    }
    if (!dragMode) return;
    if (dragMode === 'node' && !dragStart.moved && dragNodeId) {
      state.selectedId = dragNodeId;
      renderGraph();
    } else if (dragMode === 'pan' && !dragStart.moved && !spaceHeld && !e.target.closest('.node-card')) {
      state.selectedId = null;
      inspector.hidden = true;
      renderGraph();
    }
    viewport.classList.remove('panning');
    dragMode = null;
    dragNodeId = null;
  }

  viewport.addEventListener('pointerup', endPointer);
  viewport.addEventListener('pointercancel', endPointer);

  // Double-click: node -> zoom 100% & focus; canvas background -> smooth zoom in (Alt+dblclick zooms out)
  viewport.addEventListener('dblclick', (e) => {
    if (e.target.closest('.empty-card, .legend, .zoom-dock')) return;
    const card = e.target.closest('.node-card');
    if (card) {
      focusNode(card.dataset.id, { targetScale: 1, animate: true });
      return;
    }
    const factor = e.altKey ? 1 / 1.45 : 1.45;
    zoomAt(e.clientX, e.clientY, state.cam.scale * factor, { animate: true });
  });

  // Smooth proportional wheel & trackpad zoom/pan:
  // - Ctrl/Cmd + wheel (or macOS/Windows trackpad pinch): smooth continuous zoom around cursor
  // - 2-finger trackpad scroll with horizontal deltaX (or Shift+wheel): smooth canvas pan
  // - Standard vertical mouse wheel: smooth continuous exponential zoom around cursor
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    cancelCamAnimation();

    const modeScale = e.deltaMode === 1 ? 28 : (e.deltaMode === 2 ? 360 : 1);
    const dx = e.deltaX * modeScale;
    const dy = e.deltaY * modeScale;

    if (e.ctrlKey || e.metaKey) {
      const clamped = Math.max(-120, Math.min(120, dy));
      const factor = Math.exp(-clamped * 0.0085);
      zoomAt(e.clientX, e.clientY, state.cam.scale * factor, { animate: false });
      return;
    }

    if (Math.abs(dx) > 0 || e.shiftKey) {
      state.cam.x -= e.shiftKey && dx === 0 ? dy : dx;
      state.cam.y -= e.shiftKey && dx === 0 ? 0 : dy;
      applyTransform();
      return;
    }

    const clamped = Math.max(-140, Math.min(140, dy));
    const factor = Math.exp(-clamped * 0.0018);
    zoomAt(e.clientX, e.clientY, state.cam.scale * factor, { animate: false });
  }, { passive: false });

  // Prevent Safari native pinch-to-zoom page hijack over the canvas
  viewport.addEventListener('gesturestart', (e) => e.preventDefault());
  viewport.addEventListener('gesturechange', (e) => e.preventDefault());

  // Toolbar & inspector interactions
  document.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.filter-pill').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      renderGraph();
    });
  });

  sessionSelect.addEventListener('change', () => {
    state.session = sessionSelect.value;
    renderGraph();
    fitToView({ animate: true });
  });

  searchInput.addEventListener('input', () => {
    state.search = searchInput.value.trim();
    renderGraph();
  });

  zoomInBtn.addEventListener('click', () => zoomAtCenter(nextZoomStop(1), { animate: true }));
  zoomOutBtn.addEventListener('click', () => zoomAtCenter(nextZoomStop(-1), { animate: true }));
  zoomReadout.addEventListener('click', () => zoomAtCenter(1, { animate: true }));
  document.getElementById('zoom-fit').addEventListener('click', () => fitToView({ animate: true }));
  document.getElementById('reset-layout').addEventListener('click', () => {
    state.userPos.clear();
    renderGraph();
    fitToView({ animate: true });
    showToast('Layout reset');
  });
  document.getElementById('insp-close').addEventListener('click', () => {
    state.selectedId = null;
    inspector.hidden = true;
    renderGraph();
  });

  inspBody.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-jump]');
    if (btn) focusNode(btn.dataset.jump, { animate: true });
  });

  // Keyboard shortcuts (Space pan, +/- zoom, 0 = 100%, F = Fit, Arrows = step nav, Esc = close)
  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.matches && e.target.matches('input, textarea, select')) return;
    if (e.code === 'Space' && !spaceHeld) {
      if (e.target && e.target.matches && e.target.matches('button, a, [role="button"], summary')) return;
      e.preventDefault();
      spaceHeld = true;
      viewport.classList.add('space-pan');
      return;
    }
    if (e.key === 'Escape' && state.selectedId) {
      state.selectedId = null;
      inspector.hidden = true;
      renderGraph();
    } else if (e.key === 'f' || e.key === 'F' || e.key === '1') {
      fitToView({ animate: true });
    } else if (e.key === '0') {
      zoomAtCenter(1, { animate: true });
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomAtCenter(nextZoomStop(1), { animate: true });
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomAtCenter(nextZoomStop(-1), { animate: true });
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const nodes = state.graph.nodes || [];
      if (!nodes.length) return;
      const idx = nodes.findIndex((n) => n.id === state.selectedId);
      const nextIdx = idx === -1 ? 0 : Math.max(0, Math.min(nodes.length - 1, idx + (e.key === 'ArrowRight' ? 1 : -1)));
      focusNode(nodes[nextIdx].id, { animate: true });
    }
  });

  document.addEventListener('keyup', (e) => {
    if (e.code === 'Space' && spaceHeld) {
      spaceHeld = false;
      viewport.classList.remove('space-pan');
    }
  });
  window.addEventListener('blur', () => {
    spaceHeld = false;
    viewport.classList.remove('space-pan');
  });

  // Sample mode (read-only preview)
  async function setSampleMode(on) {
    state.sampleMode = on;
    btnSample.setAttribute('aria-pressed', on ? 'true' : 'false');
    if (on) {
      liveStatus.className = 'live-pill sample';
      liveLabel.textContent = 'Sample preview';
      const r = await fetch('/api/trace/sample');
      const data = await r.json();
      applySnapshot(data, true);
    } else {
      const r = await fetch('/api/trace');
      const data = await r.json();
      liveStatus.className = 'live-pill connected';
      liveLabel.textContent = 'Live';
      applySnapshot(data, true);
    }
  }

  btnSample.addEventListener('click', () => setSampleMode(!state.sampleMode));
  document.getElementById('empty-preview-btn').addEventListener('click', () => setSampleMode(true));

  // moskills Visual Suite showcase drawer
  async function loadVisualSuite() {
    try {
      const r = await fetch('/api/trace/visuals');
      const data = await r.json();
      const tools = Array.isArray(data.tools) ? data.tools : [];
      visualsBody.innerHTML = tools.map((tool) => {
        const badgeCls = tool.status === 'active' ? 'status-ok' : (tool.status === 'warn' ? 'status-warn' : 'status-info');
        const itemsHtml = Array.isArray(tool.items) && tool.items.length
          ? '<div class="visual-items">' + tool.items.map((it) => {
              const link = it.url ? '<a class="visual-link" href="' + esc(it.url) + '" target="_blank" rel="noopener">Open ↗</a>' : '';
              const cmd = it.command ? '<span class="mono" style="font-size:0.7rem;color:var(--muted)">' + esc(it.command) + '</span>' : '';
              return '<div class="visual-item"><span>' + esc(it.label) + '</span>' + (link || cmd) + '</div>';
            }).join('') + '</div>'
          : '';
        const openLink = tool.url
          ? '<a class="visual-link" href="' + esc(tool.url) + '">' + (tool.url === '/flow' || tool.url === '/' ? 'Open →' : 'Launch ↗') + '</a>'
          : '';
        return '<section class="visual-card">' +
          '<div class="visual-head">' +
            '<h3 class="visual-name">' + esc(tool.name) + '</h3>' +
            '<span class="status-pill ' + badgeCls + '">' + esc(tool.badge) + '</span>' +
          '</div>' +
          '<p class="visual-desc">' + esc(tool.description) + '</p>' +
          '<div class="visual-foot">' +
            '<code class="visual-cmd">' + esc(tool.command) + '</code>' +
            openLink +
          '</div>' +
          itemsHtml +
        '</section>';
      }).join('');
    } catch {
      visualsBody.innerHTML = '<p class="muted">Could not load visual tools list.</p>';
    }
  }

  function toggleVisuals(forceOpen) {
    const open = forceOpen !== undefined ? forceOpen : visualsDrawer.hidden;
    visualsDrawer.hidden = !open;
    btnVisuals.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      inspector.hidden = true;
      state.selectedId = null;
      loadVisualSuite();
    }
  }

  btnVisuals.addEventListener('click', () => toggleVisuals());
  document.getElementById('visuals-close').addEventListener('click', () => toggleVisuals(false));

  const btnClear = document.getElementById('btn-clear');
  let clearArmed = false;
  let clearArmTimer;
  function disarmClear() {
    clearArmed = false;
    clearTimeout(clearArmTimer);
    btnClear.textContent = 'Clear';
    btnClear.removeAttribute('aria-pressed');
  }
  btnClear.addEventListener('click', async () => {
    if (state.sampleMode) { setSampleMode(false); return; }
    if (!clearArmed) {
      clearArmed = true;
      btnClear.textContent = 'Confirm clear?';
      btnClear.setAttribute('aria-pressed', 'true');
      clearTimeout(clearArmTimer);
      clearArmTimer = setTimeout(disarmClear, 4000);
      return;
    }
    disarmClear();
    try {
      const r = await fetch('/api/trace/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Moskills-Action': '1' },
        body: '{}',
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Could not clear trace');
      state.selectedId = null;
      inspector.hidden = true;
      state.userPos.clear();
      showToast(data.message || 'Trace cleared');
    } catch (err) {
      showToast(err.message);
    }
  });

  function applySnapshot(payload, forceFit = false) {
    const prevTailId = state.lastTailId;
    state.graph = (payload && payload.graph) || { nodes: [], edges: [], lanes: [], sessions: [], stats: {} };
    const nodes = state.graph.nodes || [];
    const nextTailId = nodes.length ? nodes[nodes.length - 1].id : null;
    state.lastTailId = nextTailId;
    renderGraph();

    if (forceFit || (!state.hasFittedOnce && nodes.length > 0)) {
      state.hasFittedOnce = true;
      fitToView();
    } else if (followToggle.checked && nextTailId && nextTailId !== prevTailId) {
      followLatest();
    }
  }

  // Realtime SSE stream
  let es;
  function connect() {
    es = new EventSource('/api/trace/stream');
    es.addEventListener('open', () => {
      if (!state.sampleMode) {
        liveStatus.className = 'live-pill connected';
        liveLabel.textContent = 'Live';
      }
    });
    es.addEventListener('trace', (ev) => {
      if (state.sampleMode) return;
      try {
        const data = JSON.parse(ev.data);
        applySnapshot(data, false);
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener('error', () => {
      if (!state.sampleMode) {
        liveStatus.className = 'live-pill reconnecting';
        liveLabel.textContent = 'Reconnecting…';
      }
    });
  }

  applyTransform();
  connect();
})();
`;

module.exports = { flowHtml, FLOW_CSS, FLOW_JS };
