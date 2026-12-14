'use strict';
// Core panel: live summary of recent agent & moskills steps + Visual Suite quick links.
const { summarizeTrace } = require('../../trace.cjs');
const { discoverVisualTools } = require('../../trace-server.cjs');

const STATUS_CLASS = {
  ok: 'ok',
  warn: 'warn',
  blocked: 'err',
  failed: 'err',
  running: 'warn',
  info: '',
};

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function visualSuiteStrip(targetDir, e) {
  const { tools } = discoverVisualTools(targetDir, { mountedInDashboard: true });
  const interesting = tools.filter((t) => ['playground', 'system-diagrams', 'design-system', 'visual-gate'].includes(t.id));
  const chips = interesting.map((t) => {
    const cls = t.status === 'active' ? 'ok' : (t.status === 'warn' ? 'warn' : '');
    return `<span class="pill ${cls}" title="${e(t.description)}"><span class="dot"></span>${e(t.name)}: ${e(t.badge)}</span>`;
  });
  return `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border)">
    <div class="muted" style="font-size:0.78rem;font-weight:600;margin-bottom:6px">moskills Visual Suite · <a href="/flow">Open all in Flow →</a></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${chips.join('')}</div>
  </div>`;
}

async function render(ctx) {
  const e = ctx.escape;
  const { stats, recent } = summarizeTrace(ctx.targetDir, { limit: 6 });

  const header = `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:10px">
    <div style="display:flex;gap:6px;flex-wrap:wrap">
      <span class="pill"><span class="dot"></span>${stats.total} steps</span>
      <span class="pill"><span class="dot"></span>${stats.agent} agent · ${stats.moskills} moskills</span>
      ${stats.blocked > 0 ? `<span class="pill err"><span class="dot"></span>${stats.blocked} blocked</span>` : ''}
    </div>
    <a href="/flow" style="font-weight:600;text-decoration:none">Open Flow canvas →</a>
  </div>`;

  const suite = visualSuiteStrip(ctx.targetDir, e);

  if (!recent.length) {
    return {
      html: `${header}<p class="muted">No steps captured yet. Open <a href="/flow">Flow</a> to watch live or run <code>moskills trace demo</code>.</p>${suite}`,
    };
  }

  const rows = recent.map((ev) => {
    const cls = STATUS_CLASS[ev.status] || '';
    const where = [ev.where && ev.where.host, ev.where && ev.where.files && ev.where.files[0]].filter(Boolean).join(' · ');
    const why = (ev.why && (ev.why.reason || ev.why.trigger)) || '';
    const dur = ev.when && Number.isFinite(ev.when.durationMs) ? ` · ${ev.when.durationMs}ms` : '';
    return `<tr>
      <td><span class="pill ${cls}"><span class="dot"></span>${e(ev.category)}</span></td>
      <td>
        <div><strong>${e(ev.what && ev.what.title ? ev.what.title : ev.kind)}</strong></div>
        <div class="muted mono" style="font-size:0.78rem">${e(where || 'local')}${why ? ` · Why: ${e(why)}` : ''}</div>
      </td>
      <td class="muted mono" style="white-space:nowrap">${e(fmtTime(ev.when && ev.when.startedAt || ev.ts))}${e(dur)}</td>
    </tr>`;
  });

  return {
    html: `${header}<table><thead><tr><th>Type</th><th>Step (What / Where / Why)</th><th>When</th></tr></thead><tbody>${rows.join('')}</tbody></table>${suite}`,
  };
}

module.exports = { render };

