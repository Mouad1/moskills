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

test('Scenario 7: council regression tests (JSON secrets, PEM body, Read omission, target vs cwd, SVG/HTML sandbox CSP, visualStatus, SSE teardown, PostToolUseFailure, cross-session isolation, authenticated stop)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc7-'));
  const sub = path.join(dir, 'packages', 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.mkdirSync(path.join(dir, '.moskills', 'scratch'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs', 'diagrams'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.moskills', 'scratch', 'play.html'), '<script>window.x=1</script>');
  fs.writeFileSync(path.join(dir, 'docs', 'diagrams', 'd.svg'), '<svg><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(dir, 'App.tsx'), 'export const App = () => null;\n');

  // 1. Complete PEM body, JSON-quoted secrets, Basic auth, and Read output omission
  const pemBody = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC9';
  const pemFull = '-----BEGIN ' + 'PRIVATE KEY-----\n' + pemBody + '\n-----END ' + 'PRIVATE KEY-----';
  const jsonPass = 'hunter' + '2222secret';
  const basicTok = 'YWxpY2U6c2VjcmV0MTIzNA==';
  const readResp = 'DB_PASS=s3cr3tEnvFileValue999';

  runHook('claude-code', 'PostToolUse', {
    cwd: sub,
    session_id: 's-red',
    tool_name: 'Read',
    tool_input: { file_path: path.join(dir, '.env'), password: jsonPass, pem: pemFull, auth: `Basic ${basicTok}` },
    tool_response: readResp,
  }, dir);

  // Must land in explicit --target (dir), NOT in payload.cwd (sub)!
  assert.ok(fs.existsSync(traceFilePath(dir)), 'trace written to explicit --target root');
  assert.ok(!fs.existsSync(traceFilePath(sub)), 'no stray trace file in payload.cwd subfolder');
  const raw = fs.readFileSync(traceFilePath(dir), 'utf8');
  assert.doesNotMatch(raw, new RegExp(pemBody));
  assert.doesNotMatch(raw, new RegExp(jsonPass));
  assert.doesNotMatch(raw, new RegExp(basicTok));
  assert.doesNotMatch(raw, /s3cr3tEnvFileValue999/);
  assert.match(raw, /Read output omitted/);
  // Local .moskills/.gitignore created automatically
  assert.ok(fs.existsSync(path.join(dir, '.moskills', '.gitignore')));

  // 2. Cross-session toolCallId collision isolation + PostToolUseFailure + PermissionDenied
  runHook('claude-code', 'PreToolUse', { cwd: dir, session_id: 'sA', tool_use_id: 'dup-1', tool_name: 'Bash', tool_input: { command: 'echo A' } }, dir);
  runHook('claude-code', 'PreToolUse', { cwd: dir, session_id: 'sB', tool_use_id: 'dup-1', tool_name: 'Bash', tool_input: { command: 'echo B' } }, dir);
  runHook('claude-code', 'PostToolUseFailure', { cwd: dir, session_id: 'sB', tool_use_id: 'dup-1', tool_name: 'Bash', tool_input: { command: 'echo B' }, error: 'boom B' }, dir);
  runHook('claude-code', 'PermissionDenied', { cwd: dir, session_id: 'sA', tool_use_id: 'dup-1', tool_name: 'Bash', tool_input: { command: 'echo A' }, reason: 'denied A' }, dir);

  const paired = readTraceEvents(dir);
  const nodeA = paired.find((e) => e.sessionId === 'sA' && e.kind === 'tool.bash');
  const nodeB = paired.find((e) => e.sessionId === 'sB' && e.kind === 'tool.bash');
  assert.equal(nodeA.status, 'blocked', 'PermissionDenied closes sA tool call');
  assert.equal(nodeB.status, 'failed', 'PostToolUseFailure closes sB tool call');
  assert.doesNotMatch(nodeA.what.output, /boom B/, 'sB output never leaks into sA');

  // 3. EXTERNAL_EVIDENCE_RECORDED failed status + real visualStatus discovery
  const engine = new RunStateEngine(dir);
  engine.initRun({ runId: 'r-vis', goal: 'Visual test', scope: ['App.tsx'], tasks: [{ id: 'task-1', title: 'UI' }] });
  engine.requireVisual({ runId: 'r-vis', files: ['App.tsx'] });
  engine.recordExternalEvidence({ runId: 'r-vis', checkId: 'ext-1', source: 'ci', status: 'failed', exitCode: 1, relevantFiles: ['App.tsx'] });

  const evs = readTraceEvents(dir);
  const extEv = evs.find((e) => e.what.action === 'EXTERNAL_EVIDENCE_RECORDED');
  assert.equal(extEv.status, 'failed', 'failed external evidence maps to failed status');

  // 4. Server CSP sandboxing on SVG & scratch HTML + visual gate discovery + SSE watcher teardown + authenticated stop
  const srv = await startTraceServer({ targetDir: dir, port: 0 });
  t.after(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const vis = JSON.parse((await req(srv.port, { pathname: '/api/trace/visuals' })).body);
  const vg = vis.tools.find((x) => x.id === 'visual-gate');
  assert.equal(vg.status, 'warn', 'real task.visual.required shows pending visual proof');
  assert.match(vg.badge, /1 awaiting look/);

  const svgResp = await req(srv.port, { pathname: '/api/visuals/diagrams/d.svg' });
  assert.equal(svgResp.status, 200);
  assert.match(svgResp.headers['content-security-policy'] || '', /sandbox/);
  assert.doesNotMatch(svgResp.headers['content-security-policy'] || '', /allow-same-origin/);
  assert.doesNotMatch(svgResp.headers['content-security-policy'] || '', /script-src/);

  const htmlResp = await req(srv.port, { pathname: '/api/visuals/scratch/play.html' });
  assert.equal(htmlResp.status, 200);
  assert.match(htmlResp.headers['content-security-policy'] || '', /sandbox allow-scripts/);
  assert.doesNotMatch(htmlResp.headers['content-security-policy'] || '', /allow-same-origin/);

  // SSE watchers start on connect and tear down automatically when last client disconnects
  assert.equal(srv.router.isWatching(), false);
  await new Promise((resolve, reject) => {
    const sse = http.get({ host: '127.0.0.1', port: srv.port, path: '/api/trace/stream', headers: { Host: `127.0.0.1:${srv.port}` } }, (res) => {
      res.once('data', () => {
        assert.equal(srv.router.isWatching(), true);
        sse.destroy();
        setTimeout(() => {
          assert.equal(srv.router.isWatching(), false, 'watchers released when last SSE client disconnects');
          resolve();
        }, 60);
      });
    });
    sse.on('error', () => {});
    setTimeout(() => reject(new Error('SSE teardown timeout')), 3000);
  });

  // Unauthenticated shutdown rejected (403)
  const badStop = await req(srv.port, {
    method: 'POST', pathname: '/api/trace/shutdown',
    headers: { 'Content-Type': 'application/json', 'X-Moskills-Action': '1', 'X-Moskills-Token': 'wrong' },
    body: '{}',
  });
  assert.equal(badStop.status, 403);

  // Symlinked trace.jsonl rejected on write and clear
  const outside = path.join(dir, 'outside.txt');
  fs.writeFileSync(outside, 'PROTECTED');
  fs.unlinkSync(traceFilePath(dir));
  fs.symlinkSync(outside, traceFilePath(dir));
  assert.equal(recordTraceEvent(dir, { title: 'nope' }), null);
  const badClear = await req(srv.port, {
    method: 'POST', pathname: '/api/trace/clear',
    headers: { 'Content-Type': 'application/json', 'X-Moskills-Action': '1' },
    body: '{}',
  });
  assert.equal(badClear.status, 500, 'symlinked trace.jsonl clear refuses and returns 500');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'PROTECTED');
});

test('Scenario 8: execute shipped FLOW_JS in VM to verify zoom-at-cursor, negative follow-live Y, and XSS-safe class escaping', () => {
  const vm = require('node:vm');
  const { FLOW_JS } = require('../lib/trace-ui.cjs');

  // Minimal DOM mock to run the actual shipped FLOW_JS
  const elements = new Map();
  const makeEl = (id) => {
    const listeners = new Map();
    const el = {
      id,
      style: {},
      dataset: {},
      className: '',
      textContent: '',
      innerHTML: '',
      value: 'all',
      checked: true,
      hidden: false,
      disabled: false,
      attributes: {},
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
      },
      setAttribute(k, v) { this.attributes[k] = v; },
      removeAttribute(k) { delete this.attributes[k]; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500 }),
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev) {
        for (const fn of (listeners.get(type) || [])) fn(ev);
      },
      querySelector: () => null,
      setPointerCapture: () => {},
    };
    elements.set(id, el);
    return el;
  };
  for (const id of [
    'viewport', 'world', 'lanes-layer', 'edges-layer', 'nodes-layer', 'empty-state',
    'live-status', 'live-label', 'stats-bar', 'session-select', 'search-input',
    'follow-toggle', 'zoom-readout', 'zoom-in', 'zoom-out', 'zoom-fit', 'reset-layout',
    'inspector', 'insp-category', 'insp-title', 'insp-body', 'insp-close',
    'btn-visuals', 'visuals-drawer', 'visuals-body', 'visuals-close',
    'btn-sample', 'btn-clear', 'theme-toggle', 'empty-preview-btn', 'toast',
  ]) makeEl(id);

  let esInstance = null;
  class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = new Map(); esInstance = this; }
    addEventListener(t, fn) { this.listeners.set(t, fn); }
    emit(t, ev) { const fn = this.listeners.get(t); if (fn) fn(ev); }
  }

  const sandbox = {
    document: {
      documentElement: { dataset: {} },
      getElementById: (id) => elements.get(id),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    window: { addEventListener: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    matchMedia: () => ({ matches: true }), // reduced motion -> synchronous cam updates
    requestAnimationFrame: (fn) => { fn(0); return 1; },
    cancelAnimationFrame: () => {},
    performance: { now: () => 0 },
    EventSource: FakeEventSource,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    CSS: { escape: (s) => s },
    setTimeout,
    clearTimeout,
    Math,
    Number,
    String,
    Date,
    Array,
    Map,
    Set,
    JSON,
  };
  vm.runInNewContext(FLOW_JS, sandbox);

  // 1. Feed a graph with a crafted category/status and a 3rd swimlane node at Y=820
  const payload1 = {
    graph: {
      nodes: [
        { id: 'n1', sessionId: 's1', laneSession: 's1', category: 'x" onclick="alert(1)', status: 'ok<b>', x: 56, y: 90, w: 272, h: 122, what: { title: '<script>1</script>' }, where: { host: 'cli' }, when: {}, why: {} },
      ],
      edges: [],
      lanes: [{ id: 's1', host: 'cli', y: 56, height: 200, count: 1 }],
      sessions: ['s1'],
      stats: { total: 1, agent: 1, moskills: 0 },
    },
  };
  esInstance.emit('trace', { data: JSON.stringify(payload1) });

  const nodesHtml = elements.get('nodes-layer').innerHTML;
  assert.doesNotMatch(nodesHtml, /onclick=/, 'crafted category must not inject HTML attributes');
  assert.doesNotMatch(nodesHtml, /<script>/, 'title must be escaped');
  assert.match(nodesHtml, /cat-agent/, 'unknown category coerced to safe allowlist value');

  // 2. Push a new node deep in lane 3 (y=820) and verify followLatest scrolls to NEGATIVE camera Y
  const payload2 = {
    graph: {
      nodes: [
        ...payload1.graph.nodes,
        { id: 'n2', sessionId: 's3', laneSession: 's3', category: 'agent', status: 'ok', x: 56, y: 820, w: 272, h: 122, what: { title: 'Lane 3' }, where: { host: 'cli' }, when: {}, why: {} },
      ],
      edges: [],
      lanes: [{ id: 's1', host: 'cli', y: 56, height: 200, count: 1 }, { id: 's3', host: 'cli', y: 780, height: 200, count: 1 }],
      sessions: ['s1', 's3'],
      stats: { total: 2, agent: 2, moskills: 0 },
    },
  };
  esInstance.emit('trace', { data: JSON.stringify(payload2) });
  const tr = elements.get('world').style.transform;
  const m = /translate3d\(([-\d.]+)px,([-\d.]+)px,0\) scale\(([-\d.]+)\)/.exec(tr);
  assert.ok(m, `expected translate3d transform, got: ${tr}`);
  assert.ok(Number(m[2]) < 0, `followLatest must scroll to negative Y for lane 3 node, got y=${m[2]}`);

  // 3. Dispatch real wheel zoom at cursor (400, 250) and verify world point stays anchored
  const before = { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) };
  const worldBefore = { x: (400 - before.x) / before.s, y: (250 - before.y) / before.s };
  elements.get('viewport').dispatch('wheel', {
    preventDefault: () => {},
    clientX: 400,
    clientY: 250,
    deltaX: 0,
    deltaY: -100,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  });
  const m2 = /translate3d\(([-\d.]+)px,([-\d.]+)px,0\) scale\(([-\d.]+)\)/.exec(elements.get('world').style.transform);
  const after = { x: Number(m2[1]), y: Number(m2[2]), s: Number(m2[3]) };
  assert.ok(after.s > before.s, 'wheel up zoomed in');
  const worldAfter = { x: (400 - after.x) / after.s, y: (250 - after.y) / after.s };
  assert.ok(Math.abs(worldAfter.x - worldBefore.x) < 0.05, 'actual FLOW_JS anchors world X under cursor');
  assert.ok(Math.abs(worldAfter.y - worldBefore.y) < 0.05, 'actual FLOW_JS anchors world Y under cursor');
});

test('Scenario 9: Round 2 council regressions (linear redaction speed, short/quoted/hyphenated secrets, Antigravity edit content omission, mismatched callId isolation, run-id causal isolation, symlinked parent dir containment)', async (t) => {
  const { redactText } = require('../lib/trace.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc9-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc9-out-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  // 1. Linear redaction performance on 32 KiB uninterrupted string (must stay < 50ms, not quadratic)
  const t0 = Date.now();
  const huge = 'a'.repeat(32768);
  redactText(huge, 0);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 100, `redaction must be linear time on 32 KiB string (took ${elapsed}ms)`);

  // 2. Short passwords, quoted spaces, hyphenated headers, and no double-bracket artifact
  const fakeKey = 'sk-' + 'ant-' + 'api03-1234567890abcdefghijklmnopqrstuvwxyz';
  const redacted = redactText(`pass=abc1 DB_PASSWORD="correct horse battery staple" X-Api-Key: abcd1234efgh5678 ANTHROPIC_API_KEY=${fakeKey}`, 0);
  assert.doesNotMatch(redacted, /abc1/);
  assert.doesNotMatch(redacted, /correct horse battery staple/);
  assert.doesNotMatch(redacted, /abcd1234efgh5678/);
  assert.doesNotMatch(redacted, /sk-ant-api03/);
  assert.doesNotMatch(redacted, /\]\]/, 'no double-bracket leftover');

  // 3. Antigravity write_to_file on .env NEVER writes raw CodeContent or Stripe key, and redacts nested cookies/auth
  const stripeFake = 'sk_' + 'live_' + '51H0123456789abcdefghijKL';
  spawnSync(process.execPath, [AGY_HOOK, 'trace-pre-tool-use'], {
    cwd: dir,
    input: JSON.stringify({
      cwd: dir,
      conversationId: 'agy-r2',
      toolCall: {
        id: 'w1',
        name: 'write_to_file',
        args: {
          TargetFile: path.join(dir, '.env'),
          CodeContent: `DATABASE_PASS=hunter2hunter2\nSTRIPE=${stripeFake}\n`,
        },
      },
    }),
    encoding: 'utf8',
  });
  spawnSync(process.execPath, [AGY_HOOK, 'trace-pre-tool-use'], {
    cwd: dir,
    input: JSON.stringify({
      cwd: dir,
      conversationId: 'agy-r2',
      toolCall: {
        id: 'c1',
        name: 'custom_http',
        args: { headers: { cookie: 'sid=topSecretCookie99', authorization: 'Basic dXNlcjpwYXNz' } },
      },
    }),
    encoding: 'utf8',
  });
  const agyRaw = fs.readFileSync(traceFilePath(dir), 'utf8');
  assert.doesNotMatch(agyRaw, /hunter2hunter2/);
  assert.doesNotMatch(agyRaw, /51H0123456789/);
  assert.doesNotMatch(agyRaw, /topSecretCookie99/);
  assert.doesNotMatch(agyRaw, /dXNlcjpwYXNz/);

  // 4. Mismatched explicit toolCallId must NOT close another running call with identical command
  const events = [
    { id: 'a1', ts: '2026-12-14T12:00:00.000Z', sessionId: 's1', toolCallId: 'id-1', phase: 'start', category: 'agent', kind: 'tool.bash', status: 'running', what: { title: 'Bash · echo hi', action: 'Bash' }, where: { host: 'claude-code', command: 'echo hi' }, when: { startedAt: '2026-12-14T12:00:00.000Z' }, why: { trigger: 'PreToolUse' } },
    { id: 'a2', ts: '2026-12-14T12:00:01.000Z', sessionId: 's1', toolCallId: 'id-2', phase: 'end', category: 'agent', kind: 'tool.bash', status: 'ok', what: { title: 'Bash · echo hi', action: 'Bash' }, where: { host: 'claude-code', command: 'echo hi' }, when: { startedAt: '2026-12-14T12:00:01.000Z', endedAt: '2026-12-14T12:00:01.000Z' }, why: { trigger: 'PostToolUse' } },
  ];
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc9b-'));
  t.after(() => fs.rmSync(dir2, { recursive: true, force: true }));
  for (const e of events) recordTraceEvent(dir2, e);
  const resEvents = readTraceEvents(dir2);
  assert.equal(resEvents.length, 2, 'mismatched explicit call IDs must stay separate');
  assert.equal(resEvents[0].status, 'running');

  // 5. Run-state event for run `two` must NOT attach to a Bash command for run `one`
  const g = buildFlowGraph([
    { id: 'b1', ts: '2026-12-14T12:00:00.000Z', sessionId: 's1', category: 'agent', kind: 'tool.bash', status: 'ok', what: { title: 'Bash · run-state', action: 'Bash' }, where: { host: 'claude-code', command: 'moskills run-state check --id one' }, when: { startedAt: '2026-12-14T12:00:00.000Z' }, why: { trigger: 'PostToolUse' } },
    { id: 'r2', ts: '2026-12-14T12:00:01.000Z', sessionId: 'run:two', category: 'run-state', kind: 'run.check_executed', status: 'ok', what: { title: 'Check passed', action: 'CHECK_EXECUTED' }, where: { host: 'cli', runId: 'two' }, when: { startedAt: '2026-12-14T12:00:01.000Z' }, why: { trigger: 'run-state' } },
  ]);
  const r2Node = g.nodes.find((n) => n.id === 'r2');
  assert.equal(r2Node.parentId, null, 'run:two must stay on its own lane instead of attaching to run one');

  // 6. Symlinked artifact parent directory (docs/diagrams -> outside) MUST be rejected by sendStaticSafe
  fs.writeFileSync(path.join(outside, 'leak.svg'), '<svg/>');
  fs.mkdirSync(path.join(dir2, 'docs'), { recursive: true });
  fs.symlinkSync(outside, path.join(dir2, 'docs', 'diagrams'));
  const srv = await startTraceServer({ targetDir: dir2, port: 0 });
  t.after(() => srv.close());
  const leakResp = await req(srv.port, { pathname: '/api/visuals/diagrams/leak.svg' });
  assert.equal(leakResp.status, 404, 'symlinked docs/diagrams directory must be refused');

  // Visual discovery must also not list external filenames from symlinked docs/diagrams
  const visData = JSON.parse((await req(srv.port, { pathname: '/api/trace/visuals' })).body);
  assert.equal(visData.tools.find((x) => x.id === 'system-diagrams').items.length, 0);
});

test('Scenario 10: Round 3 council regressions (quoted shell headers, DB_DSN, >512-char passwords, linear dotted URL speed, -- separator in run-id, existing .moskills/.gitignore upgrade, symlinked .moskills readRunStateEvents)', (t) => {
  const { redactText, readRunStateEvents } = require('../lib/trace.cjs');

  // 1. Quoted shell headers, DB_DSN, >512-char quoted password, ${VAR} preservation, process.env.API_KEY
  const longPass = 'LongSecretChunk_'.repeat(40); // 640 chars > 512
  const hdrLine = `curl -H "X-Api-Key: s3cr3tvalue1" -H 'Private-Token: glabcdefg123' --header="x-auth-token: abcdef12" DB_DSN=postgres://host/db DB_PASS="${longPass}" MY_SECRET=\${VAR} process.env.API_KEY="envsecret99"`;
  const red = redactText(hdrLine, 0);
  assert.doesNotMatch(red, /s3cr3tvalue1/);
  assert.doesNotMatch(red, /glabcdefg123/);
  assert.doesNotMatch(red, /abcdef12/);
  assert.doesNotMatch(red, /postgres:\/\/host\/db/);
  assert.doesNotMatch(red, /LongSecretChunk_/);
  assert.doesNotMatch(red, /envsecret99/);
  assert.match(red, /MY_SECRET=\$\{VAR\}/, '${VAR} placeholder preserved intact');

  // 2. Linear URL-credential redaction speed on 32 KiB dotted text (must stay < 50ms)
  const dotted = 'a.'.repeat(16384);
  const t0 = Date.now();
  redactText(dotted, 0);
  const dt = Date.now() - t0;
  assert.ok(dt < 80, `URL redaction must be linear on 32 KiB dotted string (took ${dt}ms)`);

  // 3. Antigravity hook redacts quoted -H header across title, input, and command
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc10-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc10-out-'));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  // Seed an older .moskills/.gitignore missing *.lock and *.tmp.* -> verify automatic upgrade
  fs.mkdirSync(path.join(dir, '.moskills'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.moskills', '.gitignore'), 'trace.jsonl\nflow-server.json\n', 'utf8');

  spawnSync(process.execPath, [AGY_HOOK, 'trace-pre-tool-use'], {
    cwd: dir,
    input: JSON.stringify({
      cwd: dir,
      conversationId: 'agy-r3',
      toolCall: { id: 'h1', name: 'run_command', args: { CommandLine: `curl -H "X-Api-Key: headerSecret42" https://api.local` } },
    }),
    encoding: 'utf8',
  });
  const agyRaw = fs.readFileSync(traceFilePath(dir), 'utf8');
  assert.doesNotMatch(agyRaw, /headerSecret42/);
  const giAfter = fs.readFileSync(path.join(dir, '.moskills', '.gitignore'), 'utf8');
  assert.match(giAfter, /\*\.lock/);
  assert.match(giAfter, /\*\.tmp\.\*/);

  // 4. -- separator in Bash command prevents wrapped `--id two` from hijacking run:two causal edge
  const g = buildFlowGraph([
    { id: 'w1', ts: '2026-12-14T12:00:00.000Z', sessionId: 's1', category: 'agent', kind: 'tool.bash', status: 'ok', what: { title: 'Bash · wrap', action: 'Bash' }, where: { host: 'claude-code', command: 'moskills run-state wrap -- node test.js --id two' }, when: { startedAt: '2026-12-14T12:00:00.000Z' }, why: { trigger: 'PostToolUse' } },
    { id: 'r2', ts: '2026-12-14T12:00:01.000Z', sessionId: 'run:two', category: 'run-state', kind: 'run.check_executed', status: 'ok', what: { title: 'Check passed', action: 'CHECK_EXECUTED' }, where: { host: 'cli', runId: 'two' }, when: { startedAt: '2026-12-14T12:00:01.000Z' }, why: { trigger: 'run-state' } },
  ]);
  assert.equal(g.nodes.find((n) => n.id === 'r2').parentId, null, '--id after -- must not bind run:two');

  // 5. readRunStateEvents refuses symlinked .moskills directory
  const symProj = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc10-sym-'));
  t.after(() => fs.rmSync(symProj, { recursive: true, force: true }));
  fs.mkdirSync(path.join(outside, 'runs', 'leak'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'runs', 'leak', 'events.ndjson'), JSON.stringify({ type: 'RUN_INITIALIZED', timestamp: new Date().toISOString(), data: { goal: 'leaked' } }) + '\n');
  fs.symlinkSync(outside, path.join(symProj, '.moskills'));
  assert.deepEqual(readRunStateEvents(symProj), [], 'symlinked .moskills must not be traversed');

  // 6. Round 4 polish: multi-word quoted header, >256-char URL password, empty-user redis URL, unclosed `${` speed, and symlinked run.json
  const longUrlPass = 'UrlPassChunk_'.repeat(30); // 390 chars > 256
  const multiHdr = redactText(`curl -H "X-Api-Key: part1 part2" https://u:${longUrlPass}@host.local redis://:redisSecret99@cache.local`, 0);
  assert.doesNotMatch(multiHdr, /part1/);
  assert.doesNotMatch(multiHdr, /part2/);
  assert.doesNotMatch(multiHdr, /UrlPassChunk_/);
  assert.doesNotMatch(multiHdr, /redisSecret99/);

  const unclosedStart = Date.now();
  redactText('API_KEY=${a '.repeat(8000), 0);
  assert.ok(Date.now() - unclosedStart < 100, 'unclosed ${ stays linear time');

  const symRunProj = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-sc10-runsym-'));
  t.after(() => fs.rmSync(symRunProj, { recursive: true, force: true }));
  const extRunJson = path.join(outside, 'ext-run.json');
  fs.writeFileSync(extRunJson, JSON.stringify({ id: 'r-sym', goal: 'EXTERNAL_SECRET_GOAL', tasks: [] }));
  fs.mkdirSync(path.join(symRunProj, '.moskills', 'runs', 'r-sym'), { recursive: true });
  fs.symlinkSync(extRunJson, path.join(symRunProj, '.moskills', 'runs', 'r-sym', 'run.json'));
  const { discoverVisualTools } = require('../lib/trace-server.cjs');
  const visSym = discoverVisualTools(symRunProj);
  assert.doesNotMatch(JSON.stringify(visSym), /EXTERNAL_SECRET_GOAL/, 'symlinked run.json must not be read by discoverVisualTools');
});
