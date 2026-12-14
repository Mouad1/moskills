'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  redactText,
  recordTraceEvent,
  readTraceEvents,
  clearTraceEvents,
  parseHookPayload,
  buildFlowGraph,
  sampleFlowEvents,
} = require('../lib/trace.cjs');
const { RunStateEngine } = require('../lib/run-state.cjs');

function tmpProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-trace-'));
}

test('redactText scrubs tokens, keys, bearer headers, URL credentials and truncates long strings', () => {
  // Built at runtime so static secret scanners (gitleaks, GitHub push protection) stay clean.
  const fakeAws = 'AK' + 'IAIOSFODNN7EXAMPLE';
  const fakeGh = 'gh' + 'p_' + '1234567890abcdefghijklmnopqrstuvwxyzABCD';
  const fakeUrlPass = 's3cr3t' + 'Passw0rd';
  const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9' + '.payload.sig';
  const fakeApiVal = 'realSuperSecret' + 'Value9876';
  const sample = [
    `aws=${fakeAws}`,
    `gh=${fakeGh}`,
    `url=https://alice:${fakeUrlPass}@db.internal.local/app`,
    `Authorization: Bearer ${fakeJwt}`,
    `API_KEY=${fakeApiVal}`,
    'API_KEY=placeholder',
  ].join(' ');
  const out = redactText(sample, 1000);
  assert.doesNotMatch(out, new RegExp(fakeAws));
  assert.doesNotMatch(out, /ghp_1234567890/);
  assert.doesNotMatch(out, new RegExp(fakeUrlPass));
  assert.doesNotMatch(out, /eyJhbGciOiJIUzI1Ni/);
  assert.doesNotMatch(out, new RegExp(fakeApiVal));
  assert.match(out, /\[REDACTED:aws-access-key-id\]/);
  assert.match(out, /\[REDACTED:github-token\]/);
  assert.match(out, /\[REDACTED:credentials-in-url\]/);
  assert.match(out, /\[REDACTED:bearer-token\]/);
  assert.match(out, /\[REDACTED:secret-value\]/);
  assert.match(out, /API_KEY=placeholder/);

  const longOut = redactText('a'.repeat(500), 100);
  assert.ok(longOut.length < 130);
  assert.match(longOut, /\+400 chars/);
});

test('recordTraceEvent writes 4W events, respects MOSKILLS_NO_TRACE=1, and pairs Pre/PostToolUse durations', (t) => {
  const dir = tmpProject();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const skipped = recordTraceEvent(dir, { title: 'ignored' }, { env: { MOSKILLS_NO_TRACE: '1' } });
  assert.equal(skipped, null);
  assert.equal(readTraceEvents(dir).length, 0);

  const pre = parseHookPayload({
    host: 'claude-code',
    event: 'PreToolUse',
    projectDir: dir,
    payload: {
      session_id: 'sess-1',
      tool_use_id: 'call-99',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(dir, 'src/App.tsx'), old_string: 'a', new_string: 'b' },
    },
  });
  pre.when.startedAt = '2026-12-14T12:00:00.000Z';
  pre.ts = '2026-12-14T12:00:00.000Z';
  recordTraceEvent(dir, pre);

  const post = parseHookPayload({
    host: 'claude-code',
    event: 'PostToolUse',
    projectDir: dir,
    payload: {
      session_id: 'sess-1',
      tool_use_id: 'call-99',
      tool_name: 'Edit',
      tool_input: { file_path: path.join(dir, 'src/App.tsx') },
      tool_response: 'Edited cleanly',
    },
  });
  post.when.startedAt = '2026-12-14T12:00:00.250Z';
  post.when.endedAt = '2026-12-14T12:00:00.250Z';
  post.ts = '2026-12-14T12:00:00.250Z';
  recordTraceEvent(dir, post);

  const events = readTraceEvents(dir);
  assert.equal(events.length, 1, 'PreToolUse + PostToolUse with same toolCallId merge into one step');
  assert.equal(events[0].status, 'ok');
  assert.equal(events[0].when.durationMs, 250);
  assert.equal(events[0].where.host, 'claude-code');
  assert.deepEqual(events[0].where.files, ['src/App.tsx']);
  assert.match(events[0].what.output, /Edited cleanly/);

  clearTraceEvents(dir);
  assert.equal(readTraceEvents(dir).length, 0);
});

test('parseHookPayload classifies Skill calls, slash prompts, and subagents', () => {
  const dir = tmpProject();
  try {
    const skill = parseHookPayload({
      host: 'claude-code',
      event: 'PostToolUse',
      projectDir: dir,
      payload: { session_id: 's1', tool_name: 'Skill', tool_input: { skill: 'moskills:tdd', args: 'task-1' } },
    });
    assert.equal(skill.category, 'skill');
    assert.equal(skill.kind, 'skill.invoke');
    assert.match(skill.what.title, /\/tdd/);

    const slash = parseHookPayload({
      host: 'claude-code',
      event: 'UserPromptSubmit',
      projectDir: dir,
      payload: { session_id: 's1', prompt: '/gatekeeper check slice 1' },
    });
    assert.equal(slash.category, 'skill');
    assert.equal(slash.kind, 'skill.command');

    const sub = parseHookPayload({
      host: 'antigravity',
      event: 'PreToolUse',
      projectDir: dir,
      payload: { conversationId: 'c1', toolCall: { name: 'invoke_subagent', args: { Role: 'Codebase Researcher', Prompt: 'Map lib/' } } },
    });
    assert.equal(sub.category, 'agent');
    assert.equal(sub.kind, 'agent.subagent');
    assert.equal(sub.status, 'running');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RunStateEngine mirrors events into trace.jsonl and readTraceEvents deduplicates them', (t) => {
  const dir = tmpProject();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');

  const engine = new RunStateEngine(dir);
  engine.initRun({ runId: 'r1', goal: 'Ship feature', scope: ['a.js'], tasks: [{ id: 'task-1', title: 'Write code' }] });
  engine.requireVisual({ runId: 'r1', files: ['a.js'] });

  const events = readTraceEvents(dir);
  const actions = events.map((e) => e.what.action);
  assert.ok(actions.includes('RUN_INITIALIZED'));
  assert.ok(actions.includes('VISUAL_PROOF_REQUIRED'));
  assert.equal(actions.filter((a) => a === 'RUN_INITIALIZED').length, 1, 'no duplicate run-state events');
});

test('buildFlowGraph infers causal trigger branches and computes non-overlapping n8n coordinates', () => {
  const dir = tmpProject();
  try {
    const events = sampleFlowEvents(dir);
    const graph = buildFlowGraph(events);

    assert.equal(graph.nodes.length, events.length);
    assert.ok(graph.edges.length >= events.length - 1);
    assert.ok(graph.edges.some((e) => e.kind === 'trigger'), 'has causal moskills trigger branches');
    assert.ok(graph.edges.some((e) => e.kind === 'sequence'), 'has sequential agent spine edges');
    assert.equal(graph.stats.total, events.length);
    assert.ok(graph.stats.agent > 0);
    assert.ok(graph.stats.moskills > 0);
    assert.ok(graph.stats.blocked > 0);

    // Every triggered child node is placed below its parent node
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const edge of graph.edges.filter((e) => e.kind === 'trigger')) {
      const parent = byId.get(edge.from);
      const child = byId.get(edge.to);
      assert.ok(child.y > parent.y, `trigger child ${child.id} should sit below parent ${parent.id}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
