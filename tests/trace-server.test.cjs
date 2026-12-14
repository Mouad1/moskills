'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { startTraceServer } = require('../lib/trace-server.cjs');
const { startPanelHost } = require('../lib/panel-host.cjs');
const { recordTraceEvent } = require('../lib/trace.cjs');

const ROOT = path.resolve(__dirname, '..');

function req(port, { method = 'GET', pathname = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: '127.0.0.1', port, method, path: pathname, headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c) => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    r.on('error', reject);
    if (body !== undefined) r.write(typeof body === 'string' ? body : JSON.stringify(body));
    r.end();
  });
}

test('startTraceServer serves n8n Flow HTML/CSS/JS, strict CSP, loopback guard, CSRF clear, and realtime SSE', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-trace-srv-'));
  const srv = await startTraceServer({ targetDir: dir, port: 0 });
  t.after(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // HTML + strict CSP + assets
  const page = await req(srv.port, { pathname: '/' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'] || '', /script-src 'self'/);
  assert.doesNotMatch(page.headers['content-security-policy'] || '', /script-src[^;]*unsafe-inline/);
  assert.match(page.body, /id="viewport"/);
  assert.match(page.body, /id="inspector"/);

  const css = await req(srv.port, { pathname: '/assets/flow.css' });
  assert.equal(css.status, 200);
  assert.match(css.body, /\.node-card/);

  const js = await req(srv.port, { pathname: '/assets/flow.js' });
  assert.equal(js.status, 200);
  assert.doesNotThrow(() => new Function(js.body), 'flow.js must parse without syntax errors');
  assert.match(js.body, /EventSource\('\/api\/trace\/stream'\)/);
  assert.match(js.body, /zoomAtCenter/);
  assert.match(js.body, /Math\.exp\(/);
  assert.match(js.body, /gesturestart/);

  // Foreign Host refused (DNS rebinding guard)
  const evil = await req(srv.port, { pathname: '/api/trace', headers: { Host: 'evil.example:4051' } });
  assert.equal(evil.status, 403);

  // Sample endpoint returns realistic n8n flow without writing to disk
  const sample = await req(srv.port, { pathname: '/api/trace/sample' });
  assert.equal(sample.status, 200);
  const sampleJson = JSON.parse(sample.body);
  assert.ok(sampleJson.graph.nodes.length >= 10);
  assert.ok(!fs.existsSync(path.join(dir, '.moskills', 'trace.jsonl')));

  // SSE stream pushes live update when a new step is appended
  const sseUpdates = [];
  await new Promise((resolve, reject) => {
    const sseReq = http.get(
      { host: '127.0.0.1', port: srv.port, path: '/api/trace/stream', headers: { Host: `127.0.0.1:${srv.port}` } },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers['content-type'] || '', /text\/event-stream/);
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const frames = buf.split('\n\n');
          buf = frames.pop() || '';
          for (const frame of frames) {
            const m = /^data:\s*(.+)$/m.exec(frame);
            if (!m) continue;
            sseUpdates.push(JSON.parse(m[1]));
            if (sseUpdates.length === 1) {
              // Append a live step right after initial snapshot
              recordTraceEvent(dir, {
                sessionId: 'live-1',
                category: 'agent',
                kind: 'tool.edit',
                status: 'ok',
                what: { title: 'Edit · live.ts', action: 'Edit', summary: 'Live push test' },
                where: { host: 'claude-code', files: ['src/live.ts'] },
                why: { trigger: 'PostToolUse', reason: 'Verify realtime SSE push' },
              });
            }
            if (sseUpdates.length >= 2 && sseUpdates[sseUpdates.length - 1].graph.nodes.length === 1) {
              sseReq.destroy();
              resolve();
            }
          }
        });
      }
    );
    sseReq.on('error', (err) => {
      if (sseUpdates.length >= 2) resolve();
      else reject(err);
    });
    setTimeout(() => { sseReq.destroy(); reject(new Error('SSE update timed out')); }, 5000);
  });

  const latest = sseUpdates[sseUpdates.length - 1];
  assert.equal(latest.graph.nodes.length, 1);
  assert.equal(latest.graph.nodes[0].what.title, 'Edit · live.ts');

  // Clear requires X-Moskills-Action header
  const noHdr = await req(srv.port, { method: 'POST', pathname: '/api/trace/clear', body: '{}' });
  assert.equal(noHdr.status, 403);
  const cleared = await req(srv.port, {
    method: 'POST',
    pathname: '/api/trace/clear',
    headers: { 'Content-Type': 'application/json', 'X-Moskills-Action': '1' },
    body: '{}',
  });
  assert.equal(cleared.status, 200);
  const afterClear = JSON.parse((await req(srv.port, { pathname: '/api/trace' })).body);
  assert.equal(afterClear.graph.nodes.length, 0);
});

test('moskills dashboard mounts /flow and escapes HTML in trace-summary panel', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-dash-flow-'));
  recordTraceEvent(dir, {
    category: 'gate',
    kind: 'gate.commit',
    status: 'blocked',
    what: { title: 'Blocked <script>alert(1)</script>', action: 'commit-gate' },
    where: { host: 'claude-code', files: ['<b>a.js</b>'] },
    why: { trigger: 'PreToolUse', reason: 'stale <img src=x>' },
  });

  const host = await startPanelHost({ targetDir: dir, panelDirs: [path.join(ROOT, 'lib/panels')], port: 0 });
  t.after(async () => {
    await host.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const home = await req(host.port, { pathname: '/' });
  assert.equal(home.status, 200);
  assert.match(home.body, /href="\/flow"/);

  const flow = await req(host.port, { pathname: '/flow' });
  assert.equal(flow.status, 200);
  assert.match(flow.body, /href="\/"/);

  const panel = await req(host.port, { pathname: '/api/panels/trace-summary' });
  assert.equal(panel.status, 200);
  const html = JSON.parse(panel.body).html;
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Open Flow canvas/);
});

test('moskills trace CLI supports emit, list, demo, hook (fail-open), and clear', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-trace-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(ROOT, 'lib/trace-cli.cjs');

  const em = spawnSync(process.execPath, [
    cli, 'emit', '--target', dir, '--category', 'skill', '--kind', 'skill.invoke',
    '--title', 'Skill /preview', '--why', 'User shared a new idea', '--files', 'docs/prd.md', '--json',
  ], { encoding: 'utf8' });
  assert.equal(em.status, 0, em.stderr);
  const parsed = JSON.parse(em.stdout.trim());
  assert.equal(parsed.category, 'skill');
  assert.equal(parsed.why.reason, 'User shared a new idea');

  const hookOk = spawnSync(process.execPath, [cli, 'hook', '--host', 'claude-code', '--event', 'PostToolUse', '--target', dir], {
    input: JSON.stringify({ cwd: dir, session_id: 's-cli', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: 'ok' }),
    encoding: 'utf8',
  });
  assert.equal(hookOk.status, 0);

  // Bad JSON on hook stdin still exits 0 (fail-open)
  const hookBad = spawnSync(process.execPath, [cli, 'hook', '--host', 'claude-code', '--event', 'PostToolUse', '--target', dir], {
    input: '{not valid json',
    encoding: 'utf8',
  });
  assert.equal(hookBad.status, 0);

  const listed = spawnSync(process.execPath, [cli, 'list', '--target', dir, '--json'], { encoding: 'utf8' });
  assert.equal(listed.status, 0);
  const items = JSON.parse(listed.stdout);
  assert.ok(items.length >= 2);

  const clr = spawnSync(process.execPath, [cli, 'clear', '--target', dir], { encoding: 'utf8' });
  assert.equal(clr.status, 0);
  const after = JSON.parse(spawnSync(process.execPath, [cli, 'list', '--target', dir, '--json'], { encoding: 'utf8' }).stdout);
  assert.equal(after.length, 0);
});

test('Visual Suite endpoint discovers playgrounds/diagrams, blocks traversal, and SessionStart proposes live Flow URL', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-visuals-'));
  const cli = path.join(ROOT, 'lib/trace-cli.cjs');
  fs.mkdirSync(path.join(dir, '.moskills', 'scratch'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'diagrams'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.moskills', 'scratch', 'pricing.html'), '<h1>Playground</h1>');
  fs.writeFileSync(path.join(dir, 'docs', 'diagrams', 'arch.svg'), '<svg></svg>');
  fs.writeFileSync(path.join(dir, 'design.md'), '# Design\n');

  // SessionStart before server runs proposes `moskills trace start`
  const beforeHook = spawnSync(process.execPath, [cli, 'hook', '--host', 'claude-code', '--event', 'SessionStart', '--target', dir], {
    input: JSON.stringify({ cwd: dir, session_id: 's-vis' }),
    encoding: 'utf8',
  });
  assert.equal(beforeHook.status, 0);
  const beforeJson = JSON.parse(beforeHook.stdout.trim());
  assert.match(beforeJson.hookSpecificOutput.additionalContext, /moskills trace start/);

  // Start background server via CLI (`start` -> `url` -> SessionStart -> `stop`)
  const started = spawnSync(process.execPath, [cli, 'start', '--target', dir, '--port', '0'], { encoding: 'utf8' });
  assert.equal(started.status, 0, started.stderr);
  const urlMatch = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(started.stdout);
  assert.ok(urlMatch, `expected URL in stdout: ${started.stdout}`);
  const port = Number(urlMatch[1]);
  t.after(() => {
    spawnSync(process.execPath, [cli, 'stop', '--target', dir], { encoding: 'utf8' });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const urlCmd = spawnSync(process.execPath, [cli, 'url', '--target', dir], { encoding: 'utf8' });
  assert.equal(urlCmd.status, 0);
  assert.equal(urlCmd.stdout.trim(), `http://127.0.0.1:${port}/`);

  // SessionStart while server runs proposes the exact live URL
  const liveHook = spawnSync(process.execPath, [cli, 'hook', '--host', 'claude-code', '--event', 'SessionStart', '--target', dir], {
    input: JSON.stringify({ cwd: dir, session_id: 's-vis-2' }),
    encoding: 'utf8',
  });
  assert.equal(liveHook.status, 0);
  const liveJson = JSON.parse(liveHook.stdout.trim());
  assert.match(liveJson.hookSpecificOutput.additionalContext, new RegExp(`http://127\\.0\\.0\\.1:${port}/`));

  // Visual Suite API lists all 7 tools + discovered scratch playground & diagram
  const vis = await req(port, { pathname: '/api/trace/visuals' });
  assert.equal(vis.status, 200);
  const visData = JSON.parse(vis.body);
  assert.equal(visData.tools.length, 7);
  const pg = visData.tools.find((x) => x.id === 'playground');
  assert.equal(pg.items[0].label, 'pricing.html');
  const dg = visData.tools.find((x) => x.id === 'system-diagrams');
  assert.equal(dg.items[0].label, 'arch.svg');

  // Static serving works for valid artifacts and blocks traversal
  const pgPage = await req(port, { pathname: '/api/visuals/scratch/pricing.html' });
  assert.equal(pgPage.status, 200);
  assert.match(pgPage.body, /Playground/);

  const traversal = await req(port, { pathname: '/api/visuals/scratch/..%2F..%2Fdesign.md' });
  assert.equal(traversal.status, 404);

  const stopped = spawnSync(process.execPath, [cli, 'stop', '--target', dir], { encoding: 'utf8' });
  assert.equal(stopped.status, 0);
});
