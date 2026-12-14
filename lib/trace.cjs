'use strict';
// Unified realtime trace ledger and n8n-style causal flow graph builder.
// Records every agent step and every moskills hook, skill, gate and run-state
// event with explicit What / Where / When / Why fields into .moskills/trace.jsonl.
// Zero dependencies, fail-open on I/O errors, secret-redacted before writing.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PATTERNS, isPlaceholder } = require('./secret-scan.cjs');

const TRACE_FILE = 'trace.jsonl';
const MAX_SUMMARY_LEN = 240;
const MAX_PAYLOAD_LEN = 640;
const MAX_READ_EVENTS = 2000;

const URL_CREDENTIALS_GLOBAL = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+):([^\s/@'"`]+)@([^\s/'"`]+)/gi;
const BEARER_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{12,})\b/gi;
const KV_SECRET_RE = /\b([A-Za-z0-9_]*(?:SECRET(?:_?KEY)?|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTH_?KEY|CREDENTIALS?))\s*([:=])\s*(['"]?)([^\s'"`,;}\]]{6,})\3/gi;

function redactText(value, maxLen = MAX_PAYLOAD_LEN) {
  if (value === undefined || value === null) return '';
  let text = typeof value === 'string' ? value : safeStringify(value);
  if (!text) return '';

  for (const { id, re } of PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    text = text.replace(new RegExp(re.source, flags), `[REDACTED:${id}]`);
  }
  text = text.replace(URL_CREDENTIALS_GLOBAL, (full, prefix, pass, host) => {
    if (isPlaceholder(pass)) return full;
    return `${prefix}:[REDACTED:credentials-in-url]@${host}`;
  });
  text = text.replace(BEARER_RE, '$1[REDACTED:bearer-token]');
  text = text.replace(KV_SECRET_RE, (full, key, sep, quote, val) => {
    if (isPlaceholder(val)) return full;
    return `${key}${sep}${quote}[REDACTED:secret-value]${quote}`;
  });

  if (maxLen > 0 && text.length > maxLen) {
    const extra = text.length - maxLen;
    return `${text.slice(0, maxLen)}… (+${extra} chars)`;
  }
  return text;
}

function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function normalizePath(projectDir, file) {
  if (!file || typeof file !== 'string') return '';
  const trimmed = file.trim();
  if (!trimmed) return '';
  if (!projectDir) return trimmed.split(path.sep).join('/');
  const abs = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(projectDir, trimmed);
  const rel = path.relative(projectDir, abs);
  if (!rel) return '.';
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  return trimmed.split(path.sep).join('/');
}

function makeId(prefix = 'tr') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function traceFilePath(projectDir = process.cwd()) {
  return path.join(path.resolve(projectDir), '.moskills', TRACE_FILE);
}

function cleanArray(arr, projectDir) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    const n = projectDir ? normalizePath(projectDir, String(item)) : String(item || '').trim();
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

function normalizeTraceEvent(input = {}, projectDir = process.cwd()) {
  const root = path.resolve(projectDir || process.cwd());
  const nowIso = new Date().toISOString();
  const startedAt = (input.when && input.when.startedAt) || input.startedAt || input.ts || nowIso;
  const endedAt = (input.when && input.when.endedAt) || input.endedAt || (input.status === 'running' ? null : startedAt);
  let durationMs = (input.when && Number.isFinite(input.when.durationMs))
    ? input.when.durationMs
    : (Number.isFinite(input.durationMs) ? input.durationMs : null);
  if (durationMs === null && startedAt && endedAt) {
    const diff = Date.parse(endedAt) - Date.parse(startedAt);
    if (Number.isFinite(diff) && diff >= 0) durationMs = diff;
  }

  const rawWhat = input.what || {};
  const rawWhere = input.where || {};
  const rawWhy = input.why || {};

  const category = String(input.category || 'agent');
  const kind = String(input.kind || 'step');
  const status = String(input.status || 'ok');
  const sessionId = String(input.sessionId || rawWhere.sessionId || 'default');
  const parentId = input.parentId || rawWhy.parentStepId || null;

  return {
    id: String(input.id || makeId()),
    ts: String(input.ts || endedAt || startedAt || nowIso),
    sessionId,
    parentId: parentId ? String(parentId) : null,
    toolCallId: input.toolCallId ? String(input.toolCallId) : null,
    phase: input.phase ? String(input.phase) : null, // 'start' | 'end' | null
    sourceEventId: input.sourceEventId ? String(input.sourceEventId) : null,
    category, // 'agent' | 'skill' | 'hook' | 'gate' | 'run-state' | 'git'
    kind,
    status, // 'running' | 'ok' | 'warn' | 'blocked' | 'failed' | 'info'
    what: {
      title: redactText(rawWhat.title || input.title || kind, 140),
      action: redactText(rawWhat.action || input.action || kind, 80),
      summary: redactText(rawWhat.summary || input.summary || '', MAX_SUMMARY_LEN),
      input: redactText(rawWhat.input !== undefined ? rawWhat.input : (input.input || ''), MAX_PAYLOAD_LEN),
      output: redactText(rawWhat.output !== undefined ? rawWhat.output : (input.output || ''), MAX_PAYLOAD_LEN),
    },
    where: {
      host: String(rawWhere.host || input.host || 'cli'),
      agent: String(rawWhere.agent || input.agent || 'main'),
      project: String(rawWhere.project || path.basename(root) || 'project'),
      cwd: normalizePath(root, rawWhere.cwd || input.cwd || '.'),
      files: cleanArray(rawWhere.files || input.files || [], root),
      runId: rawWhere.runId || input.runId || null,
      taskId: rawWhere.taskId || input.taskId || null,
      command: redactText(rawWhere.command || input.command || '', 260),
    },
    when: {
      startedAt: String(startedAt),
      endedAt: endedAt ? String(endedAt) : null,
      durationMs,
    },
    why: {
      trigger: String(rawWhy.trigger || input.trigger || 'manual'),
      reason: redactText(rawWhy.reason || input.reason || '', MAX_SUMMARY_LEN),
      ruleIds: cleanArray(rawWhy.ruleIds || input.ruleIds || []),
      parentStepId: parentId ? String(parentId) : null,
    },
  };
}

function recordTraceEvent(projectDir, input, { env = process.env } = {}) {
  if (env && env.MOSKILLS_NO_TRACE === '1') return null;
  try {
    const root = path.resolve(projectDir || process.cwd());
    const file = traceFilePath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const event = normalizeTraceEvent(input, root);
    fs.appendFileSync(file, JSON.stringify(event) + '\n', 'utf8');
    return event;
  } catch {
    return null;
  }
}

function clearTraceEvents(projectDir = process.cwd()) {
  const file = traceFilePath(projectDir);
  try {
    if (fs.existsSync(file)) fs.writeFileSync(file, '', 'utf8');
    return true;
  } catch {
    return false;
  }
}

// Classify a tool invocation into category/kind/title/files/command/input.
function classifyTool(toolName, rawArgs, projectDir) {
  const name = String(toolName || 'tool');
  const lower = name.toLowerCase();
  const args = (rawArgs && typeof rawArgs === 'object') ? rawArgs : {};

  // Files referenced in common tool schemas (Claude Code, Antigravity, OpenCode).
  const files = [];
  for (const key of ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'notebook_path']) {
    if (typeof args[key] === 'string' && args[key].trim()) {
      files.push(normalizePath(projectDir, args[key]));
    }
  }
  const command = String(args.command || args.CommandLine || args.commandLine || args.cmd || '').trim();

  // Skill invocation
  if (lower === 'skill' || lower === 'use_skill' || lower === 'invoke_skill') {
    const skillName = String(args.skill || args.name || args.skillName || 'skill');
    return {
      category: 'skill',
      kind: 'skill.invoke',
      title: `Skill /${skillName.replace(/^\/+/, '').replace(/^moskills:/, '')}`,
      action: skillName,
      summary: args.args ? `Args: ${redactText(args.args, 140)}` : `Invoked skill ${skillName}`,
      files,
      command: '',
      input: redactText(args, MAX_PAYLOAD_LEN),
    };
  }

  // Subagent / delegation
  if (['agent', 'task', 'invoke_subagent', 'delegate_task', 'spawn_agent'].includes(lower)) {
    const role = args.subagent_type || args.Role || args.TypeName || args.description || 'subagent';
    return {
      category: 'agent',
      kind: 'agent.subagent',
      title: `Subagent · ${redactText(role, 48)}`,
      action: name,
      summary: redactText(args.description || args.Prompt || args.prompt || args.task || `Delegated to ${role}`, 180),
      files,
      command: '',
      input: redactText(args.prompt || args.Prompt || args.task || args, MAX_PAYLOAD_LEN),
    };
  }

  // Shell / command execution
  if (['bash', 'run_command', 'shell', 'terminal', 'exec'].includes(lower)) {
    const shortCmd = command ? redactText(command.split(/\r?\n/)[0], 72) : name;
    return {
      category: 'agent',
      kind: 'tool.bash',
      title: `Bash · ${shortCmd}`,
      action: name,
      summary: redactText(args.description || args.toolSummary || command || 'Shell command', 180),
      files,
      command: redactText(command, 260),
      input: redactText(command || args, MAX_PAYLOAD_LEN),
    };
  }

  // File edits / writes
  if (/edit|write|patch|replace|create/.test(lower)) {
    const primary = files[0] || '';
    return {
      category: 'agent',
      kind: 'tool.edit',
      title: primary ? `${name} · ${path.basename(primary)}` : name,
      action: name,
      summary: primary ? `Edited ${primary}` : `File edit via ${name}`,
      files,
      command: '',
      input: redactText({ file: primary, ...summarizeEditArgs(args) }, MAX_PAYLOAD_LEN),
    };
  }

  // Read / search / inspect
  if (/read|grep|glob|find|search|list|ls|cat|view/.test(lower)) {
    const target = files[0] || args.pattern || args.query || args.Query || args.SearchPath || '';
    return {
      category: 'agent',
      kind: 'tool.read',
      title: target ? `${name} · ${redactText(path.basename(String(target)) || String(target), 48)}` : name,
      action: name,
      summary: target ? `Inspected ${redactText(target, 160)}` : `Read/search via ${name}`,
      files,
      command: '',
      input: redactText(args, MAX_PAYLOAD_LEN),
    };
  }

  return {
    category: 'agent',
    kind: 'tool.call',
    title: `Tool · ${name}`,
    action: name,
    summary: files[0] ? `Target: ${files[0]}` : `Called ${name}`,
    files,
    command,
    input: redactText(args, MAX_PAYLOAD_LEN),
  };
}

function summarizeEditArgs(args) {
  const out = {};
  if (typeof args.old_string === 'string') out.removedChars = args.old_string.length;
  if (typeof args.new_string === 'string') out.addedChars = args.new_string.length;
  if (typeof args.Target === 'string') out.removedChars = args.Target.length;
  if (typeof args.Replacement === 'string') out.addedChars = args.Replacement.length;
  if (typeof args.content === 'string') out.bytes = args.content.length;
  if (typeof args.Content === 'string') out.bytes = args.Content.length;
  if (Array.isArray(args.Edits)) out.editCount = args.Edits.length;
  return out;
}

// Convert a host hook payload (Claude Code, Antigravity, OpenCode) into a trace event object.
function parseHookPayload({ host = 'claude-code', event = '', payload = {}, projectDir = process.cwd() } = {}) {
  const root = path.resolve(
    (payload && (payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]))) || projectDir || process.cwd()
  );
  const sessionId = String(
    payload.session_id || payload.sessionId || payload.sessionID || payload.conversationId || `${host}-session`
  );
  const ev = String(event || payload.hook_event_name || payload.hookEventName || '').trim();
  const evLower = ev.toLowerCase();

  if (evLower === 'sessionstart' || evLower === 'session-start') {
    const source = payload.source || payload.reason || 'new session';
    return normalizeTraceEvent({
      sessionId,
      category: 'hook',
      kind: 'session.start',
      status: 'info',
      what: {
        title: `Session started (${host})`,
        action: 'SessionStart',
        summary: `Source: ${source}`,
      },
      where: { host, agent: 'main', cwd: root },
      why: {
        trigger: 'SessionStart',
        reason: `Agent session initialized (${source})`,
      },
    }, root);
  }

  if (evLower === 'userpromptsubmit' || evLower === 'pre-invocation' || evLower === 'preinvocation') {
    const prompt = String(payload.prompt || payload.user_prompt || payload.userPrompt || payload.message || '').trim();
    const slashMatch = /^\/([a-z0-9:_-]+)/i.exec(prompt);
    const isSlash = Boolean(slashMatch);
    return normalizeTraceEvent({
      sessionId,
      category: isSlash ? 'skill' : 'agent',
      kind: isSlash ? 'skill.command' : 'turn.prompt',
      status: 'info',
      what: {
        title: isSlash ? `Command /${slashMatch[1]}` : (prompt ? `Prompt · ${redactText(prompt, 56)}` : 'Agent turn started'),
        action: ev || 'UserPromptSubmit',
        summary: prompt ? redactText(prompt, 180) : 'Turn started (prompt text not exposed by host)',
        input: redactText(prompt, MAX_PAYLOAD_LEN),
      },
      where: { host, agent: 'main', cwd: root },
      why: {
        trigger: ev || 'UserPromptSubmit',
        reason: isSlash ? `User invoked slash command /${slashMatch[1]}` : 'User submitted a prompt to the agent',
      },
    }, root);
  }

  if (evLower === 'pretooluse' || evLower === 'pre-tool-use' || evLower === 'posttooluse' || evLower === 'post-tool-use' || evLower === 'tool.execute.after') {
    const isPre = evLower.startsWith('pre');
    const toolName = payload.tool_name || (payload.toolCall && payload.toolCall.name) || payload.tool || 'tool';
    const toolArgs = payload.tool_input || (payload.toolCall && payload.toolCall.args) || payload.input || {};
    const toolCallId = payload.tool_use_id || (payload.toolCall && payload.toolCall.id) || payload.callId || null;
    const classified = classifyTool(toolName, toolArgs, root);
    const hasErr = Boolean(payload.error || payload.is_error || payload.status === 'error' || payload.status === 'failed');
    const output = payload.tool_response || payload.response || payload.output || payload.error || '';
    const status = isPre ? 'running' : (hasErr ? 'failed' : 'ok');

    return normalizeTraceEvent({
      sessionId,
      toolCallId,
      phase: isPre ? 'start' : 'end',
      category: classified.category,
      kind: classified.kind,
      status,
      what: {
        title: classified.title,
        action: classified.action,
        summary: classified.summary,
        input: classified.input,
        output: isPre ? '' : redactText(output, MAX_PAYLOAD_LEN),
      },
      where: {
        host,
        agent: payload.agent_id || payload.agentId || 'main',
        cwd: root,
        files: classified.files,
        command: classified.command,
      },
      why: {
        trigger: isPre ? 'PreToolUse' : 'PostToolUse',
        reason: classified.category === 'skill'
          ? `Agent triggered skill ${classified.action}`
          : (isPre ? `Agent started ${classified.action}` : (hasErr ? `${classified.action} failed` : `Agent finished ${classified.action}`)),
      },
    }, root);
  }

  if (evLower === 'stop' || evLower === 'subagentstop' || evLower === 'session-end') {
    return normalizeTraceEvent({
      sessionId,
      category: 'agent',
      kind: evLower === 'subagentstop' ? 'agent.subagent_stop' : 'turn.stop',
      status: 'ok',
      what: {
        title: evLower === 'subagentstop' ? 'Subagent finished' : 'Agent turn finished',
        action: ev,
        summary: payload.stop_hook_active ? 'Stop hook active' : 'Agent yielded control',
      },
      where: { host, agent: payload.agent_id || 'main', cwd: root },
      why: {
        trigger: ev,
        reason: 'Agent completed its current response turn',
      },
    }, root);
  }

  return normalizeTraceEvent({
    sessionId,
    category: 'hook',
    kind: `hook.${evLower || 'event'}`,
    status: 'info',
    what: {
      title: `Hook · ${ev || 'event'}`,
      action: ev || 'hook',
      summary: redactText(payload, 160),
    },
    where: { host, agent: 'main', cwd: root },
    why: {
      trigger: ev || 'hook',
      reason: `Host emitted ${ev || 'hook'} event`,
    },
  }, root);
}

// Convert one RunStateEngine events.jsonl record into a normalized 4W trace event.
function mapRunStateEvent(runId, raw, runMeta, projectDir) {
  const type = String(raw.type || 'RUN_EVENT');
  const d = raw.data || {};
  const ts = raw.timestamp || new Date().toISOString();
  const sourceEventId = `rs:${runId}:${type}:${ts}:${d.taskId || ''}:${d.checkId || ''}`;
  const runGoal = runMeta && runMeta.goal ? runMeta.goal : runId;

  const baseWhere = {
    host: 'cli',
    agent: raw.actor || 'coordinator',
    cwd: '.',
    files: d.files || d.scope || [],
    runId,
    taskId: d.taskId || null,
    command: d.command || '',
  };

  let category = 'run-state';
  let kind = `run.${type.toLowerCase()}`;
  let status = 'ok';
  let title = `Run-state · ${type}`;
  let summary = '';
  let reason = `Run ${runId} (${runGoal})`;
  let ruleIds = Array.isArray(d.rules) ? d.rules : [];

  switch (type) {
    case 'RUN_INITIALIZED':
      title = `Run init · ${redactText(d.goal || runId, 48)}`;
      summary = `${d.taskCount || 0} task(s) scoped`;
      reason = 'New verifiable moskills run started';
      status = 'info';
      break;
    case 'CHECK_EXECUTED':
    case 'CHECK_WRAPPED':
      title = `Check ${d.passed === false || (Number.isInteger(d.exitCode) && d.exitCode !== 0) ? 'failed' : 'passed'} · ${d.checkId || d.command || 'check'}`;
      status = (d.passed === false || (Number.isInteger(d.exitCode) && d.exitCode !== 0)) ? 'failed' : 'ok';
      summary = d.command ? `Command: ${redactText(d.command, 140)} (exit ${d.exitCode ?? 0})` : `Exit ${d.exitCode ?? 0}`;
      reason = d.taskId ? `Recorded verification proof for ${d.taskId}` : 'Recorded check proof in run-state';
      break;
    case 'TASK_COMPLETED':
      title = `Task completed · ${d.taskId || ''}`;
      summary = `${(d.requiredCheckIds || []).length} required check(s) verified`;
      reason = 'All required checks passed with fresh file hashes';
      status = 'ok';
      break;
    case 'TASK_FAILED':
      title = `Task failed · ${d.taskId || ''}`;
      summary = `Check ${d.checkId || ''} exited with ${d.exitCode ?? 'error'}`;
      reason = 'Wrapped check command returned non-zero exit code';
      status = 'failed';
      break;
    case 'TASK_INVALIDATED':
      category = 'gate';
      title = `Proof stale · ${d.taskId || ''}`;
      summary = `Check ${d.checkId || ''} invalidated`;
      reason = d.reason || 'Scoped file changed after proof was recorded';
      status = 'warn';
      break;
    case 'VISUAL_PROOF_REQUIRED':
      category = 'gate';
      kind = 'gate.visual';
      title = `Visual proof required · ${d.taskId || ''}`;
      summary = (d.files || []).length ? `UI files: ${d.files.join(', ')}` : 'UI edit flagged';
      reason = 'UI file changed; screenshot or user look required before done';
      status = 'warn';
      break;
    case 'EXTERNAL_EVIDENCE_RECORDED':
      title = `Evidence recorded · ${d.checkId || d.source || 'proof'}`;
      summary = `Source: ${d.source || 'external'}`;
      reason = 'External or visual proof ingested into run-state';
      status = 'ok';
      break;
    case 'HUMAN_ACCEPTANCE_RECORDED':
      category = 'gate';
      title = `Accepted by ${d.acceptedBy || 'user'}`;
      summary = d.notes || 'Human acceptance recorded';
      reason = 'User explicitly accepted the verified run';
      status = 'ok';
      break;
    case 'HUMAN_ACCEPTANCE_INVALIDATED':
      category = 'gate';
      title = 'Acceptance invalidated';
      summary = d.reason || 'Scope changed after acceptance';
      reason = d.reason || 'Scoped file changed after human acceptance';
      status = 'warn';
      break;
    case 'COMMIT_GATE_BYPASSED':
      category = 'gate';
      kind = 'gate.commit';
      title = 'Commit gate bypassed';
      summary = (d.problems || []).join('; ') || 'Bypassed via MOSKILLS_NO_COMMIT_GATE=1';
      reason = 'User explicitly bypassed commit gate with stale/missing proof';
      status = 'warn';
      break;
    case 'TASK_LEASE_ACQUIRED':
    case 'TASK_LEASE_RECLAIMED':
    case 'TASK_CLAIMED':
      title = `Lease · ${d.taskId || ''} (${d.agentId || raw.actor || 'agent'})`;
      summary = d.leaseId ? `Lease ${d.leaseId}` : 'Task claimed';
      reason = 'Agent acquired lease to work on task without collision';
      status = 'info';
      break;
    case 'TASK_LEASE_RELEASED':
      title = `Lease released · ${d.taskId || ''}`;
      summary = d.agentId ? `Agent ${d.agentId}` : 'Released';
      reason = 'Agent released task lease';
      status = 'info';
      break;
    case 'CHALLENGER_REVIEW_RECORDED':
    case 'CHALLENGER_DISPATCHED':
      title = `Challenger · ${d.verdict || type.toLowerCase()}`;
      summary = d.summary || d.reviewer || 'Independent review step';
      reason = 'Independent challenger review of run evidence';
      status = d.verdict === 'fail' || d.verdict === 'needs_fix' ? 'warn' : 'ok';
      break;
    case 'RUN_RESUMED':
      title = `Run resumed · ${runId}`;
      summary = d.nextTaskId ? `Next ready: ${d.nextTaskId}` : 'Checked run freshness';
      reason = 'Verified hashes and computed next ready task';
      status = 'info';
      break;
    default:
      summary = redactText(d, 160);
      break;
  }

  return normalizeTraceEvent({
    id: `rs_${crypto.createHash('sha1').update(sourceEventId).digest('hex').slice(0, 12)}`,
    ts,
    sessionId: `run:${runId}`,
    sourceEventId,
    category,
    kind,
    status,
    what: {
      title,
      action: type,
      summary,
      input: redactText(d, MAX_PAYLOAD_LEN),
      output: '',
    },
    where: baseWhere,
    when: { startedAt: ts, endedAt: ts, durationMs: Number.isFinite(d.durationMs) ? d.durationMs : 0 },
    why: { trigger: 'run-state', reason, ruleIds },
  }, projectDir);
}

function readRunStateEvents(projectDir = process.cwd()) {
  const root = path.resolve(projectDir);
  const runsDir = path.join(root, '.moskills', 'runs');
  const out = [];
  let dirs = [];
  try {
    dirs = fs.readdirSync(runsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return out;
  }
  for (const runId of dirs) {
    let runMeta = null;
    try {
      runMeta = JSON.parse(fs.readFileSync(path.join(runsDir, runId, 'run.json'), 'utf8'));
    } catch {
      runMeta = null;
    }
    const evFile = fs.existsSync(path.join(runsDir, runId, 'events.ndjson'))
      ? path.join(runsDir, runId, 'events.ndjson')
      : path.join(runsDir, runId, 'events.jsonl');
    if (!fs.existsSync(evFile)) continue;
    let lines = [];
    try {
      lines = fs.readFileSync(evFile, 'utf8').split(/\r?\n/).filter(Boolean);
    } catch {
      continue;
    }
    for (const line of lines) {
      try {
        const raw = JSON.parse(line);
        out.push(mapRunStateEvent(runId, raw, runMeta, root));
      } catch {
        // ignore corrupt line
      }
    }
  }
  return out;
}

// Collapse matching PreToolUse ('start') + PostToolUse ('end') pairs into one step with duration.
function pairStartEndEvents(events) {
  const out = [];
  const openByCallId = new Map();
  const openBySig = new Map();

  for (const ev of events) {
    if (ev.phase === 'start') {
      const copy = { ...ev, what: { ...ev.what }, where: { ...ev.where }, when: { ...ev.when }, why: { ...ev.why } };
      out.push(copy);
      if (copy.toolCallId) openByCallId.set(copy.toolCallId, copy);
      const sig = `${copy.sessionId}|${copy.what.action}|${(copy.where.files || []).join(',')}|${copy.where.command || ''}`;
      openBySig.set(sig, copy);
      continue;
    }

    if (ev.phase === 'end') {
      let match = ev.toolCallId ? openByCallId.get(ev.toolCallId) : null;
      if (!match) {
        const sig = `${ev.sessionId}|${ev.what.action}|${(ev.where.files || []).join(',')}|${ev.where.command || ''}`;
        const candidate = openBySig.get(sig);
        if (candidate && candidate.status === 'running') {
          const dt = Date.parse(ev.ts) - Date.parse(candidate.when.startedAt);
          if (!Number.isFinite(dt) || (dt >= 0 && dt <= 10 * 60 * 1000)) {
            match = candidate;
            openBySig.delete(sig);
          }
        }
      }
      if (match) {
        if (ev.toolCallId) openByCallId.delete(ev.toolCallId);
        match.status = ev.status;
        match.ts = ev.ts;
        match.when.endedAt = ev.when.endedAt || ev.ts;
        const diff = Date.parse(match.when.endedAt) - Date.parse(match.when.startedAt);
        match.when.durationMs = Number.isFinite(diff) && diff >= 0 ? diff : match.when.durationMs;
        if (ev.what.output) match.what.output = ev.what.output;
        if (ev.what.summary && !match.what.summary) match.what.summary = ev.what.summary;
        if (ev.status === 'failed' || ev.status === 'blocked') {
          match.why.reason = ev.why.reason || match.why.reason;
        }
        continue;
      }
    }

    out.push(ev);
  }
  return out;
}

function readTraceEvents(projectDir = process.cwd(), { includeRunState = true, limit = MAX_READ_EVENTS } = {}) {
  const root = path.resolve(projectDir);
  const file = traceFilePath(root);
  const direct = [];
  const mirroredSourceIds = new Set();

  if (fs.existsSync(file)) {
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          const norm = normalizeTraceEvent(parsed, root);
          direct.push(norm);
          if (norm.sourceEventId) mirroredSourceIds.add(norm.sourceEventId);
        } catch {
          // skip corrupt JSON line
        }
      }
    } catch {
      // ignore read failure
    }
  }

  let combined = direct;
  if (includeRunState) {
    const rsEvents = readRunStateEvents(root).filter((e) => !e.sourceEventId || !mirroredSourceIds.has(e.sourceEventId));
    combined = direct.concat(rsEvents);
  }

  combined.sort((a, b) => {
    const ta = Date.parse(a.when.startedAt || a.ts) || 0;
    const tb = Date.parse(b.when.startedAt || b.ts) || 0;
    return ta - tb;
  });

  const paired = pairStartEndEvents(combined);
  if (limit > 0 && paired.length > limit) {
    return paired.slice(paired.length - limit);
  }
  return paired;
}

function isMoskillsCategory(category) {
  return ['hook', 'skill', 'gate', 'run-state', 'git'].includes(category);
}

// Infer causal parent for a moskills gate/hook triggered right after an agent step.
function inferCausalParent(ev, priorNodes) {
  if (ev.parentId && priorNodes.some((n) => n.id === ev.parentId)) {
    return { parentId: ev.parentId, kind: isMoskillsCategory(ev.category) ? 'trigger' : 'sequence' };
  }

  // Look back across the most recent 12 nodes within 30s for a clear causal trigger.
  const evTime = Date.parse(ev.when.startedAt || ev.ts) || 0;
  const recent = [];
  for (let i = priorNodes.length - 1; i >= 0 && recent.length < 12; i--) {
    const cand = priorNodes[i];
    const ct = Date.parse(cand.when.startedAt || cand.ts) || 0;
    if (evTime && ct && (evTime - ct) > 30000) break;
    recent.push(cand);
  }

  // Commit gate or secret scan triggered by a git commit command
  if (ev.kind === 'gate.commit' || ev.kind === 'gate.secret' || ev.kind === 'git.pre-commit') {
    const gitNode = recent.find((n) => n.category === 'agent' && /\bgit\b.*\bcommit\b/.test(n.where.command || ''));
    if (gitNode) return { parentId: gitNode.id, kind: 'trigger' };
  }

  // Visual flag triggered by an edit to the same UI file
  if (ev.kind === 'gate.visual') {
    const evFiles = new Set(ev.where.files || []);
    const editNode = recent.find((n) => n.kind === 'tool.edit' && (n.where.files || []).some((f) => evFiles.has(f)));
    if (editNode) return { parentId: editNode.id, kind: 'trigger' };
  }

  // Context/notice hook triggered by SessionStart or UserPromptSubmit
  if (ev.kind === 'hook.context' || ev.kind === 'hook.notice') {
    const triggerNode = recent.find((n) => n.kind === 'session.start' || n.kind === 'turn.prompt' || n.kind === 'skill.command');
    if (triggerNode) return { parentId: triggerNode.id, kind: 'trigger' };
  }

  // Run-state events triggered by a Bash call running `moskills run-state`
  if (ev.category === 'run-state') {
    const runCmd = recent.find((n) => n.kind === 'tool.bash' && /run-state/.test(n.where.command || ''));
    if (runCmd) return { parentId: runCmd.id, kind: 'trigger' };
  }

  // Fall back to sequential link within the same session (spine)
  for (let i = priorNodes.length - 1; i >= 0; i--) {
    const cand = priorNodes[i];
    if (cand.sessionId === ev.sessionId && !cand._isBranch) {
      return { parentId: cand.id, kind: 'sequence' };
    }
  }
  return { parentId: null, kind: 'root' };
}

// Build an n8n-style workflow graph with deterministic coordinates, edges, lanes, and stats.
function buildFlowGraph(events = []) {
  const NODE_W = 272;
  const NODE_H = 122;
  const COL_GAP = 72;
  const BRANCH_Y_GAP = 148;
  const LANE_GAP = 100;
  const PAD_X = 56;
  const PAD_Y = 56;

  const nodes = [];
  const edges = [];
  const nodeById = new Map();
  const sessionOrder = [];
  const sessionNodes = new Map();

  for (const ev of events) {
    const link = inferCausalParent(ev, nodes);
    const parent = link.parentId ? nodeById.get(link.parentId) : null;
    const isBranch = link.kind === 'trigger' && parent !== null;

    // Branches join their parent's session lane so causal chains stay visually glued together.
    const laneSession = isBranch ? parent.laneSession : ev.sessionId;
    if (!sessionNodes.has(laneSession)) {
      sessionNodes.set(laneSession, []);
      sessionOrder.push(laneSession);
    }

    const node = {
      ...ev,
      laneSession,
      _isBranch: isBranch,
      _parentId: parent ? parent.id : null,
      _edgeKind: link.kind,
      _children: [],
      x: 0,
      y: 0,
      w: NODE_W,
      h: NODE_H,
    };

    nodes.push(node);
    nodeById.set(node.id, node);
    sessionNodes.get(laneSession).push(node);

    if (parent) {
      parent._children.push(node);
      edges.push({
        id: `e_${parent.id}_${node.id}`,
        from: parent.id,
        to: node.id,
        kind: link.kind, // 'sequence' | 'trigger'
        status: node.status,
        label: link.kind === 'trigger' ? (node.why.trigger || 'triggered') : '',
      });
    }
  }

  // Deterministic n8n-style left-to-right layout per session lane, with triggered moskills branches below parent.
  const lanes = [];
  let cursorY = PAD_Y;

  for (const sessId of sessionOrder) {
    const laneList = sessionNodes.get(sessId) || [];
    const spine = laneList.filter((n) => !n._isBranch);
    let maxRow = 0;

    // Position spine nodes left-to-right
    spine.forEach((n, idx) => {
      n.x = PAD_X + idx * (NODE_W + COL_GAP);
      n.y = cursorY + 34;
    });

    // Position triggered child branches directly underneath/right-shifted from their parent
    const branchCountByParent = new Map();
    const branches = laneList.filter((n) => n._isBranch);
    for (const b of branches) {
      const p = nodeById.get(b._parentId);
      const depth = (branchCountByParent.get(b._parentId) || 0) + 1;
      branchCountByParent.set(b._parentId, depth);
      if (p) {
        b.x = p.x + 48;
        b.y = p.y + depth * BRANCH_Y_GAP;
        const row = Math.round((b.y - (cursorY + 34)) / BRANCH_Y_GAP);
        if (row > maxRow) maxRow = row;
      } else {
        b.x = PAD_X;
        b.y = cursorY + 34 + BRANCH_Y_GAP;
        maxRow = Math.max(maxRow, 1);
      }
    }

    const laneHeight = 34 + (maxRow + 1) * BRANCH_Y_GAP + 20;
    const first = laneList[0];
    lanes.push({
      id: sessId,
      label: sessId,
      host: first ? first.where.host : 'cli',
      y: cursorY,
      height: laneHeight,
      count: laneList.length,
    });
    cursorY += laneHeight + LANE_GAP;
  }

  // Strip internal scratch fields before returning JSON
  const cleanNodes = nodes.map((n) => {
    const { _isBranch, _parentId, _edgeKind, _children, ...rest } = n;
    return {
      ...rest,
      parentId: _parentId,
      isBranch: _isBranch,
      childIds: _children.map((c) => c.id),
    };
  });

  const stats = {
    total: cleanNodes.length,
    agent: cleanNodes.filter((n) => n.category === 'agent').length,
    moskills: cleanNodes.filter((n) => isMoskillsCategory(n.category)).length,
    hooks: cleanNodes.filter((n) => n.category === 'hook').length,
    skills: cleanNodes.filter((n) => n.category === 'skill').length,
    gates: cleanNodes.filter((n) => n.category === 'gate').length,
    runState: cleanNodes.filter((n) => n.category === 'run-state').length,
    running: cleanNodes.filter((n) => n.status === 'running').length,
    blocked: cleanNodes.filter((n) => n.status === 'blocked' || n.status === 'failed').length,
    warnings: cleanNodes.filter((n) => n.status === 'warn').length,
  };

  return {
    nodes: cleanNodes,
    edges,
    lanes,
    sessions: sessionOrder,
    stats,
  };
}

function summarizeTrace(projectDir = process.cwd(), { limit = 6 } = {}) {
  const events = readTraceEvents(projectDir);
  const graph = buildFlowGraph(events);
  const recent = events.slice(-limit).reverse();
  return {
    stats: graph.stats,
    sessions: graph.sessions,
    recent,
  };
}

function sampleFlowEvents(projectDir = process.cwd()) {
  const root = path.resolve(projectDir);
  const t0 = Date.now() - 48000;
  const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString();
  const sess = 'demo-claude-01';

  const raw = [
    {
      id: 'demo_1',
      ts: iso(0),
      sessionId: sess,
      category: 'hook',
      kind: 'session.start',
      status: 'info',
      what: { title: 'Session started (claude-code)', action: 'SessionStart', summary: 'Workspace opened in moskills project' },
      where: { host: 'claude-code', agent: 'main', cwd: '.' },
      when: { startedAt: iso(0), endedAt: iso(40), durationMs: 40 },
      why: { trigger: 'SessionStart', reason: 'Agent session initialized' },
    },
    {
      id: 'demo_2',
      ts: iso(60),
      sessionId: sess,
      parentId: 'demo_1',
      category: 'hook',
      kind: 'hook.context',
      status: 'ok',
      what: { title: 'moskills · context injected', action: 'context', summary: 'Loaded saved plan, active run default, and skill routing' },
      where: { host: 'claude-code', agent: 'moskills', cwd: '.', runId: 'default' },
      when: { startedAt: iso(45), endedAt: iso(115), durationMs: 70 },
      why: { trigger: 'SessionStart', reason: 'moskills SessionStart hook ensures scope & next step stay in context', ruleIds: ['MSK-001'] },
    },
    {
      id: 'demo_3',
      ts: iso(3200),
      sessionId: sess,
      category: 'agent',
      kind: 'turn.prompt',
      status: 'info',
      what: { title: 'Prompt · Add invoice discount slider', action: 'UserPromptSubmit', summary: 'Add an interactive discount slider to the quote page with tests.' },
      where: { host: 'claude-code', agent: 'main', cwd: '.' },
      when: { startedAt: iso(3200), endedAt: iso(3210), durationMs: 10 },
      why: { trigger: 'UserPromptSubmit', reason: 'User asked to build a UI feature with tests' },
    },
    {
      id: 'demo_4',
      ts: iso(3600),
      sessionId: sess,
      parentId: 'demo_3',
      category: 'skill',
      kind: 'skill.invoke',
      status: 'ok',
      what: { title: 'Skill /tdd', action: 'moskills:tdd', summary: 'Routed build request to test-first workflow' },
      where: { host: 'claude-code', agent: 'main', cwd: '.', runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(3550), endedAt: iso(3900), durationMs: 350 },
      why: { trigger: 'skill-routing', reason: 'moskills standard routes code implementation requests to /tdd', ruleIds: ['MSK-002'] },
    },
    {
      id: 'demo_5',
      ts: iso(6200),
      sessionId: sess,
      category: 'agent',
      kind: 'tool.edit',
      status: 'ok',
      what: { title: 'Edit · QuoteSlider.tsx', action: 'Edit', summary: 'Added discount slider component and range validation', input: 'file: src/QuoteSlider.tsx (+48 / -4)' },
      where: { host: 'claude-code', agent: 'main', cwd: '.', files: ['src/QuoteSlider.tsx'], runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(5900), endedAt: iso(6200), durationMs: 300 },
      why: { trigger: 'PostToolUse', reason: 'Implementing discount slider for task-2' },
    },
    {
      id: 'demo_6',
      ts: iso(6280),
      sessionId: sess,
      parentId: 'demo_5',
      category: 'gate',
      kind: 'gate.visual',
      status: 'warn',
      what: { title: 'Gate · visual-flag triggered', action: 'visual-flag', summary: 'src/QuoteSlider.tsx flagged — screenshot or user look required' },
      where: { host: 'claude-code', agent: 'moskills', cwd: '.', files: ['src/QuoteSlider.tsx'], runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(6220), endedAt: iso(6280), durationMs: 60 },
      why: { trigger: 'PostToolUse', reason: 'Edited UI file (.tsx) triggers visual-proof gate on task-2', ruleIds: ['MSK-VIS'] },
    },
    {
      id: 'demo_7',
      ts: iso(12400),
      sessionId: sess,
      category: 'agent',
      kind: 'tool.bash',
      status: 'ok',
      what: { title: 'Bash · moskills run-state wrap --task task-2', action: 'Bash', summary: 'Ran unit tests through run-state wrapper', output: 'PASS src/QuoteSlider.test.tsx (6 tests)' },
      where: { host: 'claude-code', agent: 'main', cwd: '.', command: 'moskills run-state wrap --task task-2 -- npm test', runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(9800), endedAt: iso(12400), durationMs: 2600 },
      why: { trigger: 'PostToolUse', reason: 'Verify green tests and record hash-bound proof' },
    },
    {
      id: 'demo_8',
      ts: iso(12450),
      sessionId: sess,
      parentId: 'demo_7',
      category: 'run-state',
      kind: 'run.check_wrapped',
      status: 'ok',
      what: { title: 'Check passed · npm test', action: 'CHECK_WRAPPED', summary: 'Exit 0 · hashes recorded for 2 files' },
      where: { host: 'cli', agent: 'coordinator', cwd: '.', files: ['src/QuoteSlider.tsx', 'src/QuoteSlider.test.tsx'], runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(12410), endedAt: iso(12450), durationMs: 40 },
      why: { trigger: 'run-state', reason: 'Recorded fresh verification evidence for task-2' },
    },
    {
      id: 'demo_9',
      ts: iso(18500),
      sessionId: sess,
      category: 'agent',
      kind: 'tool.bash',
      status: 'blocked',
      what: { title: 'Bash · git commit -m "Add discount slider"', action: 'Bash', summary: 'Attempted commit before visual proof was recorded' },
      where: { host: 'claude-code', agent: 'main', cwd: '.', command: 'git commit -m "Add discount slider"', files: ['src/QuoteSlider.tsx'] },
      when: { startedAt: iso(18400), endedAt: iso(18500), durationMs: 100 },
      why: { trigger: 'PreToolUse', reason: 'Agent attempted git commit' },
    },
    {
      id: 'demo_10',
      ts: iso(18520),
      sessionId: sess,
      parentId: 'demo_9',
      category: 'gate',
      kind: 'gate.commit',
      status: 'blocked',
      what: { title: 'Gate · commit-gate DENIED', action: 'commit-gate', summary: 'task-2 missing visual proof for src/QuoteSlider.tsx' },
      where: { host: 'claude-code', agent: 'moskills', cwd: '.', files: ['src/QuoteSlider.tsx'], runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(18420), endedAt: iso(18520), durationMs: 100 },
      why: { trigger: 'PreToolUse', reason: 'Commit blocked because UI task lacks visual screenshot proof', ruleIds: ['MSK-GATE'] },
    },
    {
      id: 'demo_11',
      ts: iso(25200),
      sessionId: sess,
      category: 'run-state',
      kind: 'run.external_evidence_recorded',
      status: 'ok',
      what: { title: 'Evidence recorded · visual-task-2', action: 'EXTERNAL_EVIDENCE_RECORDED', summary: 'Screenshot verified on desktop and mobile' },
      where: { host: 'cli', agent: 'coordinator', cwd: '.', files: ['src/QuoteSlider.tsx'], runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(25150), endedAt: iso(25200), durationMs: 50 },
      why: { trigger: 'run-state', reason: 'Visual check passed and ingested into run-state' },
    },
    {
      id: 'demo_12',
      ts: iso(29800),
      sessionId: sess,
      category: 'agent',
      kind: 'tool.bash',
      status: 'ok',
      what: { title: 'Bash · git commit -m "Add discount slider"', action: 'Bash', summary: 'Committed cleanly after all proofs passed' },
      where: { host: 'claude-code', agent: 'main', cwd: '.', command: 'git commit -m "Add discount slider"', files: ['src/QuoteSlider.tsx', 'src/QuoteSlider.test.tsx'] },
      when: { startedAt: iso(29200), endedAt: iso(29800), durationMs: 600 },
      why: { trigger: 'PostToolUse', reason: 'Retry git commit with complete proof' },
    },
    {
      id: 'demo_13',
      ts: iso(29420),
      sessionId: sess,
      parentId: 'demo_12',
      category: 'gate',
      kind: 'gate.commit',
      status: 'ok',
      what: { title: 'Gate · commit-gate allowed', action: 'commit-gate', summary: 'All staged files have fresh test + visual proof' },
      where: { host: 'claude-code', agent: 'moskills', cwd: '.', files: ['src/QuoteSlider.tsx', 'src/QuoteSlider.test.tsx'], runId: 'default', taskId: 'task-2' },
      when: { startedAt: iso(29250), endedAt: iso(29420), durationMs: 170 },
      why: { trigger: 'PreToolUse', reason: 'Verified proof hashes match staged files' },
    },
    {
      id: 'demo_14',
      ts: iso(29610),
      sessionId: sess,
      parentId: 'demo_12',
      category: 'gate',
      kind: 'gate.secret',
      status: 'ok',
      what: { title: 'Gate · secret-scan clean', action: 'secret-scan', summary: '0 secrets found across 2 staged files' },
      where: { host: 'git', agent: 'moskills', cwd: '.', files: ['src/QuoteSlider.tsx', 'src/QuoteSlider.test.tsx'] },
      when: { startedAt: iso(29450), endedAt: iso(29610), durationMs: 160 },
      why: { trigger: 'git-pre-commit', reason: 'Pre-commit hook scanned staged diff for leaked credentials' },
    },
  ];

  return raw.map((e) => normalizeTraceEvent(e, root));
}

module.exports = {
  TRACE_FILE,
  redactText,
  normalizeTraceEvent,
  recordTraceEvent,
  clearTraceEvents,
  parseHookPayload,
  mapRunStateEvent,
  readRunStateEvents,
  readTraceEvents,
  buildFlowGraph,
  summarizeTrace,
  sampleFlowEvents,
  traceFilePath,
  isMoskillsCategory,
};
