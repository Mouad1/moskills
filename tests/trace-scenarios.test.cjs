'use strict';
// Adversarial multi-scenario challenge suite for moskills Live Flow, hooks,
// causal graph layout, secret redaction, security boundaries, daemon recovery,
// port fallback, and zoom math invariants.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const {
  recordTraceEvent,
  readTraceEvents,
  buildFlowGraph,
  traceFilePath,
} = require('../lib/trace.cjs');
const {
  startTraceServer,
  readLiveServerInfo,
  writeServerInfo,
} = require('../lib/trace-server.cjs');
const { RunStateEngine } = require('../lib/run-state.cjs');

const ROOT = path.resolve(__dirname, '..');
const TRACE_CLI = path.join(ROOT, 'lib/trace-cli.cjs');
const AGY_HOOK = path.join(ROOT, 'templates/antigravity/hooks/moskills-hook.cjs');
const OC_PLUGIN = path.join(ROOT, 'templates/opencode/plugins/moskills/index.js');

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

function runHook(host, event, payload, dir, extraEnv = {}) {
  return spawnSync(process.execPath, [TRACE_CLI, 'hook', '--host', host, '--event', event, '--target', dir], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

test('Scenario 1: full Claude Code + moskills lifecycle produces accurate causal DAG with 4Ws', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/Widget.tsx'), 'export const Widget = () => <div/>;\n');

  // 1. SessionStart + context
  runHook('claude-code', 'SessionStart', { cwd: dir, session_id: 's1', source: 'startup' }, dir);
  recordTraceEvent(dir, {
    sessionId: 's1', category: 'hook', kind: 'hook.context', status: 'ok',
    what: { title: 'moskills · context (SessionStart)', action: 'context', summary: 'plan injected' },
    where: { host: 'claude-code', agent: 'moskills', cwd: dir },
    why: { trigger: 'SessionStart', reason: 'Keep plan loaded' },
  });

  // 2. Prompt + Skill /tdd
  runHook('claude-code', 'UserPromptSubmit', { cwd: dir, session_id: 's1', prompt: 'Build widget with tests' }, dir);
  runHook('claude-code', 'PostToolUse', { cwd: dir, session_id: 's1', tool_name: 'Skill', tool_input: { skill: 'moskills:tdd' } }, dir);

  // 3. Edit UI file (Pre + Post merged) -> triggers visual-flag
  runHook('claude-code', 'PreToolUse', {
    cwd: dir, session_id: 's1', tool_use_id: 'u-edit-1', tool_name: 'Edit',
    tool_input: { file_path: path.join(dir, 'src/Widget.tsx') },
  }, dir);
  runHook('claude-code', 'PostToolUse', {
    cwd: dir, session_id: 's1', tool_use_id: 'u-edit-1', tool_name: 'Edit',
    tool_input: { file_path: path.join(dir, 'src/Widget.tsx') }, tool_response: 'ok',
  }, dir);

  // Real RunStateEngine + visual-flag hook
  const engine = new RunStateEngine(dir);
  engine.initRun({ runId: 'r1', goal: 'Widget', scope: ['src/Widget.tsx'], tasks: [{ id: 'task-1', title: 'Widget UI' }] });
  const vf = spawnSync(process.execPath, [path.join(ROOT, 'lib/visual-flag.cjs')], {
    input: JSON.stringify({ cwd: dir, session_id: 's1', tool_input: { file_path: path.join(dir, 'src/Widget.tsx') } }),
    encoding: 'utf8',
  });
  assert.equal(vf.status, 0);

  // 4. git commit attempt -> commit-gate blocked + secret-scan
  runHook('claude-code', 'PreToolUse', {
    cwd: dir, session_id: 's1', tool_use_id: 'u-git-1', tool_name: 'Bash',
    tool_input: { command: 'git commit -m "wip"' },
  }, dir);
  recordTraceEvent(dir, {
    sessionId: 's1', category: 'gate', kind: 'gate.commit', status: 'blocked',
    what: { title: 'Gate · commit-gate DENIED', action: 'commit-gate', summary: 'missing visual proof' },
    where: { host: 'claude-code', agent: 'moskills', cwd: dir, files: ['src/Widget.tsx'], command: 'git commit -m "wip"' },
    why: { trigger: 'PreToolUse', reason: 'task-1 requires visual proof' },
  });
  recordTraceEvent(dir, {
    sessionId: 's1', category: 'gate', kind: 'gate.secret', status: 'ok',
    what: { title: 'Gate · secret-scan clean', action: 'secret-scan', summary: '0 findings' },
    where: { host: 'git', agent: 'moskills', cwd: dir, files: ['src/Widget.tsx'] },
    why: { trigger: 'git-pre-commit', reason: 'Clean diff' },
  });

  const events = readTraceEvents(dir);
  const graph = buildFlowGraph(events);

  // Verify Pre+Post Edit merged into one node with files + status ok
  const editNodes = graph.nodes.filter((n) => n.kind === 'tool.edit');
  assert.equal(editNodes.length, 1);
  assert.equal(editNodes[0].status, 'ok');
  assert.deepEqual(editNodes[0].where.files, ['src/Widget.tsx']);

  // Verify causal triggers branched off their parent nodes
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const visNode = graph.nodes.find((n) => n.kind === 'gate.visual' && n.what.action === 'visual-flag');
  assert.ok(visNode, 'visual-flag event recorded');
  assert.equal(visNode.parentId, editNodes[0].id, 'visual-flag branches from the Edit node');

  const commitNode = graph.nodes.find((n) => n.kind === 'tool.bash' && /git commit/.test(n.where.command));
  const gateCommit = graph.nodes.find((n) => n.kind === 'gate.commit');
  const gateSecret = graph.nodes.find((n) => n.kind === 'gate.secret');
  assert.equal(gateCommit.parentId, commitNode.id, 'commit-gate branches from git commit node');
  assert.equal(gateSecret.parentId, commitNode.id, 'secret-scan branches from git commit node');
  assert.notEqual(gateCommit.y, gateSecret.y, 'multiple triggered gates under one parent do not overlap');
  assert.ok(byId.get(gateCommit.id).y > commitNode.y);
});

test('Scenario 2: Antigravity and OpenCode hooks trace tools, redact secrets, and announce live Flow URL', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc2-'));
  const srv = await startTraceServer({ targetDir: dir, port: 0 });
  t.after(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Antigravity SessionStart picks up live server URL
  const agyStart = spawnSync(process.execPath, [AGY_HOOK, 'session-start'], {
    cwd: dir,
    input: JSON.stringify({ cwd: dir, conversationId: 'agy-1' }),
    encoding: 'utf8',
    env: { ...process.env, MOSKILLS_NO_CONTEXT: '1', MOSKILLS_CLI: '/nonexistent' },
  });
  assert.equal(agyStart.status, 0);
  const agyOut = JSON.parse(agyStart.stdout.trim());
  assert.ok(agyOut.injectSteps.some((s) => s.systemMessage.systemMessage.includes(srv.url)));

  // Antigravity Pre + Post tool call with secret in command -> merged + redacted
  const secretCmd = 'curl -H "Authorization: Bearer superSecretJwtToken123456" https://api.local';
  spawnSync(process.execPath, [AGY_HOOK, 'trace-pre-tool-use'], {
    cwd: dir,
    input: JSON.stringify({ cwd: dir, conversationId: 'agy-1', toolCall: { id: 'tc1', name: 'run_command', args: { CommandLine: secretCmd } } }),
    encoding: 'utf8',
  });
  spawnSync(process.execPath, [AGY_HOOK, 'trace-post-tool-use'], {
    cwd: dir,
    input: JSON.stringify({ cwd: dir, conversationId: 'agy-1', toolCall: { id: 'tc1', name: 'run_command', args: { CommandLine: secretCmd } } }),
    encoding: 'utf8',
  });

  // OpenCode plugin traces non-edit tool + announces live URL on session.context
  const copy = path.join(dir, 'oc-plugin.mjs');
  fs.copyFileSync(OC_PLUGIN, copy);
  const mod = await import(pathToFileURL(copy).href);
  const hooks = {};
  await mod.default.setup({
    location: { directory: dir },
    session: { hook: (_, fn) => { hooks.session = fn; return Promise.resolve(); } },
    permission: { hook: (_, fn) => { hooks.permission = fn; return Promise.resolve(); } },
    tool: { hook: (_, fn) => { hooks.tool = fn; return Promise.resolve(); } },
  });
  const sysEvent = { sessionID: 'oc-1', system: [] };
  process.env.MOSKILLS_NO_CONTEXT = '1';
  process.env.MOSKILLS_CLI = '/nonexistent';
  hooks.session(sysEvent);
  assert.ok(sysEvent.system.some((p) => p.text.includes(srv.url)));
  hooks.tool({ sessionID: 'oc-1', tool: 'bash', status: 'completed', input: { command: 'PASSWORD=myRealPassword999 npm test' } });

  const rawTrace = fs.readFileSync(traceFilePath(dir), 'utf8');
  assert.doesNotMatch(rawTrace, /superSecretJwtToken123456/);
  assert.doesNotMatch(rawTrace, /myRealPassword999/);
  const events = readTraceEvents(dir);
  assert.ok(events.some((e) => e.where.host === 'antigravity' && e.kind === 'tool.bash' && e.status === 'ok'));
  assert.ok(events.some((e) => e.where.host === 'opencode' && e.kind === 'tool.bash'));
});

test('Scenario 3 & 4: corrupt JSONL, 250-node stress graph, XSS, and full secret-pattern redaction', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  // Built at runtime so static secret scanners stay clean.
  const fakeAws = 'AK' + 'IAIOSFODNN7EXAMPLE';
  const fakeGh = 'gh' + 'p_' + '1234567890abcdefghijklmnopqrstuvwxyzABCD';
  const fakeAnt = 'sk-' + 'ant-' + 'api03-1234567890abcdefghijklmnopqrstuvwxyz';
  const fakeOai = 'sk-' + 'proj-' + '1234567890abcdefghijklmnopqrstuvwxyzABCDEFGH';
  const fakeSlack = 'xo' + 'xb-' + '1234567890-abcdefghij';
  const fakeDbPass = 'UltraSecret' + 'Pass123';
  const fakeSecretVal = 'TopSecretProduction' + 'Value42';
  const secrets = [
    '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----',
    fakeAws,
    fakeGh,
    fakeAnt,
    fakeOai,
    fakeSlack,
    `postgres://admin:${fakeDbPass}@prod.db:5432/main`,
    `SECRET_KEY=${fakeSecretVal}`,
  ];
  recordTraceEvent(dir, {
    sessionId: 'sec-1',
    category: 'agent',
    kind: 'tool.bash',
    what: { title: 'Run <script>alert(1)</script>', input: secrets.join(' '), output: secrets.join(' ') },
    where: { host: 'claude-code', command: secrets.join(' ') },
    why: { trigger: 'PostToolUse', reason: 'Testing redaction' },
  });

  // Inject corrupt / partial JSON lines directly into trace.jsonl
  fs.appendFileSync(traceFilePath(dir), '{"broken": true\nnot-json-at-all\n\n', 'utf8');

  // Stress with 250 events across 3 sessions
  const baseTime = Date.parse('2026-12-14T12:00:00.000Z');
  for (let i = 0; i < 250; i++) {
    const ts = new Date(baseTime + i * 1000).toISOString();
    recordTraceEvent(dir, {
      ts,
      sessionId: `sess-${i % 3}`,
      category: i % 5 === 0 ? 'gate' : 'agent',
      kind: i % 5 === 0 ? 'gate.commit' : 'tool.read',
      status: i % 17 === 0 ? 'blocked' : 'ok',
      what: { title: `Step ${i}`, summary: 'x'.repeat(2000) },
      where: { host: 'claude-code', files: [`src/f${i}.js`] },
      when: { startedAt: ts, endedAt: ts, durationMs: i },
      why: { trigger: 'PostToolUse', reason: `Step ${i}` },
    });
  }

  const rawFile = fs.readFileSync(traceFilePath(dir), 'utf8');
  for (const s of [fakeAws, fakeGh.slice(0, 14), fakeAnt.slice(0, 12), fakeOai.slice(0, 14), fakeSlack.slice(0, 14), fakeDbPass, fakeSecretVal]) {
    assert.doesNotMatch(rawFile, new RegExp(s), `secret leaked: ${s}`);
  }

  const events = readTraceEvents(dir);
  assert.equal(events.length, 251, 'corrupt lines skipped without losing valid events');
  assert.ok(events[1].what.summary.length <= 265, 'long summaries truncated');

  const graph = buildFlowGraph(events);
  assert.equal(graph.nodes.length, 251);
  for (const n of graph.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `valid coordinates for ${n.id}`);
  }
  // Swimlanes never overlap vertically
  for (let i = 1; i < graph.lanes.length; i++) {
    assert.ok(graph.lanes[i].y >= graph.lanes[i - 1].y + graph.lanes[i - 1].height, 'lanes do not overlap');
  }
});

test('Scenario 5: security boundaries block symlink escape, bad extensions, cross-origin writes, and DNS rebinding', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc5-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.html'), 'TOP_SECRET_OUTSIDE');
  fs.mkdirSync(path.join(dir, '.moskills', 'scratch'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.moskills', 'scratch', 'bad.js'), 'console.log(1)');
  fs.symlinkSync(path.join(outside, 'secret.html'), path.join(dir, '.moskills', 'scratch', 'escape.html'));

  const srv = await startTraceServer({ targetDir: dir, port: 0 });
  t.after(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  // Symlink pointing outside .moskills/scratch MUST be rejected
  assert.equal((await req(srv.port, { pathname: '/api/visuals/scratch/escape.html' })).status, 404);
  // Disallowed file extension rejected
  assert.equal((await req(srv.port, { pathname: '/api/visuals/scratch/bad.js' })).status, 404);
  // Malformed URI encoding handled safely (404, never crash)
  assert.equal((await req(srv.port, { pathname: '/api/visuals/scratch/%E0%A4%A' })).status, 404);
  // Cross-origin POST clear rejected even with X-Moskills-Action
  const xOrigin = await req(srv.port, {
    method: 'POST', pathname: '/api/trace/clear',
    headers: { Origin: 'https://evil.example', 'X-Moskills-Action': '1', 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(xOrigin.status, 403);
  // Foreign Host refused
  assert.equal((await req(srv.port, { pathname: '/api/trace/visuals', headers: { Host: 'evil.example:4051' } })).status, 403);
});

test('Scenario 6: stale PID auto-cleanup, busy-port fallback, and MOSKILLS_AUTO_FLOW=1 auto-start', async (t) => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc6a-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc6b-'));

  // Write a stale flow-server.json with a dead PID
  fs.mkdirSync(path.join(dir1, '.moskills'), { recursive: true });
  fs.writeFileSync(path.join(dir1, '.moskills', 'flow-server.json'), JSON.stringify({
    pid: 99999999,
    flowUrl: 'http://127.0.0.1:49999/',
  }));
  assert.equal(readLiveServerInfo(dir1), null, 'dead PID cleaned up automatically');

  // Start server on a busy port in dir1, then verify fallbackOnBusy picks a free port for dir2
  const blocker = await startTraceServer({ targetDir: dir1, port: 0 });
  const fallback = await startTraceServer({ targetDir: dir2, port: blocker.port, fallbackOnBusy: true });
  t.after(async () => {
    await blocker.close();
    await fallback.close();
    spawnSync(process.execPath, [TRACE_CLI, 'stop', '--target', dir1], { encoding: 'utf8' });
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  });
  assert.notEqual(fallback.port, blocker.port, 'busy port fell back cleanly to an ephemeral port');

  // Verify MOSKILLS_AUTO_FLOW=1 auto-starts Flow on SessionStart in a fresh project
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc6c-'));
  t.after(() => {
    spawnSync(process.execPath, [TRACE_CLI, 'stop', '--target', dir3], { encoding: 'utf8' });
    fs.rmSync(dir3, { recursive: true, force: true });
  });
  const autoRes = runHook('claude-code', 'SessionStart', { cwd: dir3, session_id: 'auto-1' }, dir3, { MOSKILLS_AUTO_FLOW: '1' });
  assert.equal(autoRes.status, 0);
  const autoJson = JSON.parse(autoRes.stdout.trim());
  const urlMatch = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(autoJson.hookSpecificOutput.additionalContext);
  assert.ok(urlMatch, `expected auto-started live URL in SessionStart context: ${autoRes.stdout}`);
  const liveResp = await req(Number(urlMatch[1]), { pathname: '/api/trace' });
  assert.equal(liveResp.status, 200);
});

test('Scenario 8: zoom-at-cursor math preserves world point and keeps adaptive grid aligned across 15%-300%', () => {
  // Mirror the exact math in lib/trace-ui.cjs to verify invariants across full zoom range
  const MIN_ZOOM = 0.15;
  const MAX_ZOOM = 3.0;
  let cam = { x: 120, y: -45, scale: 1.0 };
  const mx = 420;
  const my = 280;
  const worldBefore = { x: (mx - cam.x) / cam.scale, y: (my - cam.y) / cam.scale };

  for (const delta of [-140, -60, -20, 40, 140, 140, -140, -140, -140]) {
    const clamped = Math.max(-140, Math.min(140, delta));
    const factor = Math.exp(-clamped * 0.0018);
    const nextScale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, cam.scale * factor));
    const ratio = nextScale / cam.scale;
    cam = {
      x: mx - (mx - cam.x) * ratio,
      y: my - (my - cam.y) * ratio,
      scale: nextScale,
    };
    const worldAfter = { x: (mx - cam.x) / cam.scale, y: (my - cam.y) / cam.scale };
    assert.ok(Math.abs(worldAfter.x - worldBefore.x) < 1e-6, 'world X under cursor stays anchored');
    assert.ok(Math.abs(worldAfter.y - worldBefore.y) < 1e-6, 'world Y under cursor stays anchored');

    let grid = 24 * cam.scale;
    while (grid < 14) grid *= 2;
    while (grid > 48) grid /= 2;
    const gx = ((cam.x % grid) + grid) % grid;
    const gy = ((cam.y % grid) + grid) % grid;
    assert.ok(grid >= 14 && grid <= 48);
    assert.ok(gx >= 0 && gx < grid && gy >= 0 && gy < grid);
  }
});
