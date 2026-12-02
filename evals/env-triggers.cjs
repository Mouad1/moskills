#!/usr/bin/env node
'use strict';
// Replays evals/triggers/*/case.yaml with plain `claude -p` under a chosen HOME,
// so the session sees exactly the plugins installed there (moskills alone, or
// moskills next to superpowers). `claude plugin eval` loads only the plugin under
// test, so it cannot measure collisions with other installed plugins.
//
// Usage: node evals/env-triggers.cjs --home DIR [--runs 3] [--tag T] [--case GLOB]
//                                    [--max-cost-usd 10] [--out FILE.json]
//                                    [--fail-on-pack NAME]     a run fails when any skill of that plugin is called
//                                    [--project-settings FILE] copied to .claude/settings.local.json of each run folder
//                                    [--claude-md FILE]        written as the global CLAUDE.md of the test home
//                                    [--standard]              each run folder is a project with the moskills standard (moskills init)
//                                    [--list]                  print the cases, the run count and a cost estimate; run nothing
//                                    [--moskills DIR]          the moskills checkout whose CLI does the init of --standard (default: this one)
//                                    [--min-pass N]            exit 0 when at least N runs pass (default: every run)
// A case folder can hold two more files next to case.yaml:
//   project/            copied into the run folder, after the init of --standard (saved notes, a plan)
//   setup-prompts.txt   earlier turns of the same session, one per line (`/compact` compacts); only the last prompt is graded
// No dependencies. Needs `claude` on PATH and a credential in the environment.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function args(argv) {
  const o = { runs: 3, tags: [], forbid: [], standard: false, maxCost: Infinity, cases: path.join(__dirname, 'triggers'), moskills: path.join(__dirname, '..') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--home') { o.home = v; i++; }
    else if (a === '--runs') { o.runs = Number(v); i++; }
    else if (a === '--tag') { o.tags.push(v); i++; }
    else if (a === '--case') { o.glob = v; i++; }
    else if (a === '--max-cost-usd') { o.maxCost = Number(v); i++; }
    else if (a === '--out') { o.out = v; i++; }
    else if (a === '--cases-dir') { o.cases = v; i++; }
    else if (a === '--fail-on-pack') { o.forbid.push(v); i++; }
    else if (a === '--project-settings') { o.projectSettings = v; i++; }
    else if (a === '--claude-md') { o.claudeMd = v; i++; }
    else if (a === '--list') { o.list = true; }
    else if (a === '--standard') { o.standard = true; }
    else if (a === '--moskills') { o.moskills = v; i++; }
    else if (a === '--min-pass') { o.minPass = Number(v); i++; }
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!o.home) throw new Error('--home DIR is required');
  return o;
}

// Reads the small subset of YAML the trigger cases use.
function readCase(file) {
  const text = fs.readFileSync(file, 'utf8');
  const scalar = (key, from = text) => {
    const m = from.match(new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm'));
    if (!m) return undefined;
    let v = m[1].trim();
    if (v.startsWith('"')) return JSON.parse(v);
    if (v.startsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
    return v;
  };
  const tags = (text.match(/^tags:\s*\[(.*)\]$/m) || [, ''])[1].split(',').map((t) => t.trim()).filter(Boolean);
  const graderText = text.split(/^graders:\s*$/m)[1] || '';
  const min = scalar('min', graderText), max = scalar('max', graderText);
  const dir = path.dirname(file), setupFile = path.join(dir, 'setup-prompts.txt');
  return {
    name: scalar('name'),
    dir,
    setup: fs.existsSync(setupFile) ? fs.readFileSync(setupFile, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : [],
    tags,
    prompt: scalar('prompt'),
    maxTurns: Number(scalar('max_turns') || 6),
    tools: (text.match(/allowed_tools:\s*\[(.*)\]/) || [, 'Read, Glob, Grep, Skill'])[1].split(',').map((t) => t.trim()),
    match: scalar('input_match', graderText),
    min: min === undefined ? 1 : Number(min),
    max: max === undefined ? Infinity : Number(max)
  };
}

// First line of a CLAUDE.md this harness wrote into a test home, so it removes only its own file.
const CLAUDE_MD_MARKER = '<!-- written by evals/env-triggers.cjs -->';
// Measured on 2026-11-24 next to superpowers: 87 runs cost $9.07 (docs/evals.md).
const COST_PER_RUN_USD = 0.1;

// Prepares the run folder: the moskills standard when asked (as `moskills init` installs it, with no
// saved driver), then the files of the case, then the project settings under test (for example a
// plugin switched off for this project).
function prepareCwd(cwd, projectSettings, { standard = false, moskills = path.join(__dirname, '..'), home, caseDir } = {}) {
  if (standard) {
    const res = spawnSync('sh', [path.join(moskills, 'moskills'), 'init', '--no-hooks', '--target', cwd], {
      encoding: 'utf8', timeout: 120000,
      env: { ...process.env, ...(home ? { HOME: home } : {}), MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_CLAUDE: '/nonexistent/claude' }
    });
    if (res.status !== 0) throw new Error(`moskills init failed in ${cwd}: ${res.stderr || res.stdout}`);
  }
  const files = caseDir && path.join(caseDir, 'project');
  if (files && fs.existsSync(files)) fs.cpSync(files, cwd, { recursive: true });
  if (!projectSettings) return;
  fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
  fs.copyFileSync(projectSettings, path.join(cwd, '.claude', 'settings.local.json'));
}

// Sets, or clears, the global CLAUDE.md of the test home. A file without the marker is never touched.
function prepareHome(home, claudeMd) {
  const file = path.join(home, '.claude', 'CLAUDE.md');
  if (claudeMd) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${CLAUDE_MD_MARKER}\n${fs.readFileSync(claudeMd, 'utf8')}`);
  } else if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').startsWith(CLAUDE_MD_MARKER)) {
    fs.unlinkSync(file);
  }
}

// Reads the stream-json output of one session. `skills` holds the Skill calls of the last answer
// only (the calls between the last two results); the calls before it are in `earlier`.
// `turns` is the number of prompts: each one ends with a result, `/compact` too.
function parseStream(stdout, turns = 1) {
  const out = { skills: [], earlier: [], cost: 0, plugins: null, error: null, compacted: false };
  let done = 0, open = [];
  for (const line of (stdout || '').split('\n')) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'system' && e.subtype === 'init') out.plugins = out.plugins || (e.plugins || []).map((p) => p.name);
    if (e.type === 'system' && e.subtype === 'compact_boundary') out.compacted = true;
    if (e.type === 'assistant') {
      for (const b of e.message?.content || []) {
        if (b.type === 'tool_use' && b.name === 'Skill') open.push(String(b.input?.skill || ''));
      }
    }
    if (e.type === 'result') {
      done++;
      out.earlier.push(...out.skills);
      out.skills = open;
      open = [];
      // In one session the reported cost is cumulative, so the highest value is the total.
      out.cost = Math.max(out.cost, e.total_cost_usd || 0);
      // Running out of turns is a normal end (the case is graded on the skills called so far).
      if (e.terminal_reason === 'api_error') out.error = `api error: ${String(e.result || e.terminal_reason).slice(0, 200)}`;
      if (e.terminal_reason === 'max_turns') out.maxTurns = true;
    }
  }
  // A session that stopped without a result (a timeout): its calls still count, as before.
  if (open.length) { out.earlier.push(...out.skills); out.skills = open; }
  if (!out.error && turns > 1 && done < turns) out.error = `the session answered ${done} of ${turns} prompts`;
  return out;
}

// Runs one session with several prompts: the next prompt goes in when the result of the one before
// arrives. Prompts sent all at once lose the prompt after `/compact` (seen with Claude Code 2.1.332).
// This file starts itself with --drive for that, so the caller can stay synchronous.
function drive(prompts, claudeArgs) {
  const { spawn } = require('node:child_process');
  const child = spawn('claude', claudeArgs, { stdio: ['pipe', 'pipe', 'inherit'] });
  let sent = 0, buffer = '';
  const send = () => child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompts[sent++] } }) + '\n');
  child.stdout.on('data', (d) => {
    process.stdout.write(d);
    buffer += d;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== 'result') continue;
      if (sent < prompts.length) send(); else child.stdin.end();
    }
  });
  child.stdin.on('error', () => {}); // the session ended early; the missing results report it
  child.on('error', (err) => { process.stderr.write(String(err)); process.exitCode = 1; });
  child.on('close', (code) => { process.exitCode = code ?? 1; });
  send();
}

function runOnce(c, home, projectSettings, o = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'env-trigger-'));
  const prompts = [...(c.setup || []), c.prompt];
  const many = prompts.length > 1;
  const claudeArgs = [
    '-p', '--output-format', 'stream-json', '--verbose', ...(many ? ['--input-format', 'stream-json'] : []),
    '--max-turns', String(c.maxTurns), '--allowed-tools', c.tools.join(',')
  ];
  const opts = { cwd, encoding: 'utf8', timeout: 300000 * prompts.length, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, HOME: home } };
  let res;
  try {
    prepareCwd(cwd, projectSettings, { standard: o.standard, moskills: o.moskills, home, caseDir: c.dir });
    // Earlier turns and the graded prompt go into one session, so a compaction happens inside it.
    res = many
      ? spawnSync(process.execPath, [__filename, '--drive', JSON.stringify(prompts), ...claudeArgs], opts)
      : spawnSync('claude', claudeArgs, { ...opts, input: c.prompt });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
  const out = parseStream(res.stdout, prompts.length);
  if (!out.error && (res.error || (res.status !== 0 && !out.plugins))) out.error = String(res.error || res.stderr).slice(0, 300);
  return out;
}

// Which pack ran the request: superpowers as soon as one of its skills is called, else moskills, else none.
function ledBy(skills) {
  if (skills.some((s) => s.startsWith('superpowers:'))) return 'superpowers';
  return skills.some((s) => s.startsWith('moskills:')) ? 'moskills' : 'none';
}

function grade(c, skills, forbid = []) {
  // A forbidden plugin fails the run as soon as one of its skills is called, whatever else ran.
  if (skills.some((s) => s.includes(':') && forbid.includes(s.split(':')[0]))) return false;
  // Only moskills skills count: another plugin's skill of the same name firing
  // (superpowers:writing-skills) is recorded in the report but never passes a case.
  const ours = skills.filter((s) => s.startsWith('moskills:'));
  const re = c.match ? new RegExp(c.match) : null;
  const n = re ? ours.filter((s) => re.test(JSON.stringify({ skill: s }))).length : ours.length;
  return n >= c.min && n <= c.max;
}

function main() {
  const o = args(process.argv.slice(2));
  const glob = o.glob && new RegExp(`^${o.glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const cases = fs.readdirSync(o.cases).sort()
    .map((d) => path.join(o.cases, d, 'case.yaml')).filter((f) => fs.existsSync(f)).map(readCase)
    .filter((c) => o.tags.every((t) => c.tags.includes(t)) && (!glob || glob.test(c.name)));
  if (o.list) {
    const runs = cases.length * o.runs;
    console.log([...cases.map((c) => `${c.name}  [${c.tags.join(', ')}]`), '',
      `${cases.length} cases × ${o.runs} runs = ${runs} runs, about $${(runs * COST_PER_RUN_USD).toFixed(2)} (at $${COST_PER_RUN_USD.toFixed(2)} per run)`].join('\n'));
    return;
  }
  prepareHome(o.home, o.claudeMd);
  const report = { home: o.home, forbid: o.forbid, projectSettings: o.projectSettings || null, standard: o.standard, claudeMd: o.claudeMd || null, startedAt: new Date().toISOString(), plugins: null, cost: 0, partial: false, cases: [] };
  for (const c of cases) {
    const row = { name: c.name, prompt: c.prompt, passed: 0, runs: [] };
    for (let i = 0; i < o.runs; i++) {
      if (report.cost >= o.maxCost) { report.partial = true; break; }
      const r = runOnce(c, o.home, o.projectSettings, o);
      report.plugins = report.plugins || r.plugins;
      report.cost += r.cost;
      const ok = !r.error && grade(c, r.skills, o.forbid);
      row.passed += ok ? 1 : 0;
      row.runs.push({ passed: ok, skills: r.skills, earlier: r.earlier, compacted: r.compacted, ledBy: ledBy(r.skills), cost: r.cost, error: r.error, maxTurns: !!r.maxTurns });
      process.stderr.write(`${c.name} ${i + 1}/${o.runs}: ${ok ? 'pass' : 'FAIL'} [${r.skills.join(', ') || 'no skill'}]${r.maxTurns ? ' (max turns)' : ''}${r.error ? ' ERROR ' + r.error : ''}\n`);
    }
    report.cases.push(row);
    if (report.partial) break;
  }
  const lines = [`plugins: ${(report.plugins || []).join(', ')}`, '', '| Case | Passed | Skills fired |', '|---|---|---|'];
  for (const r of report.cases) {
    const fired = {};
    for (const run of r.runs) for (const s of run.skills.length ? run.skills : ['(none)']) fired[s] = (fired[s] || 0) + 1;
    lines.push(`| ${r.name} | ${r.passed} / ${r.runs.length} | ${Object.entries(fired).map(([s, n]) => `${s} ×${n}`).join(', ')} |`);
  }
  const total = report.cases.reduce((a, r) => a + r.passed, 0), runs = report.cases.reduce((a, r) => a + r.runs.length, 0);
  const all = report.cases.flatMap((r) => r.runs);
  const led = { moskills: 0, superpowers: 0, none: 0 };
  for (const run of all) led[run.ledBy]++;
  const multi = all.filter((run) => run.earlier.length || run.compacted);
  lines.push('', `led by: moskills ${led.moskills}, superpowers ${led.superpowers}, no skill ${led.none}`);
  if (multi.length) lines.push(`runs with earlier turns: ${multi.length}, of which ${multi.filter((run) => run.compacted).length} compacted`);
  lines.push(`${total} / ${runs} runs passed, $${report.cost.toFixed(2)}${report.partial ? ' (stopped at --max-cost-usd)' : ''}`);
  console.log(lines.join('\n'));
  if (o.out) fs.writeFileSync(o.out, JSON.stringify(report, null, 2));
  const enough = o.minPass === undefined ? total === runs : total >= o.minPass;
  process.exitCode = enough && !report.partial ? 0 : 1;
}

if (require.main === module) {
  if (process.argv[2] === '--drive') drive(JSON.parse(process.argv[3]), process.argv.slice(4));
  else main();
}
module.exports = { args, readCase, grade, parseStream, ledBy, prepareCwd, prepareHome, CLAUDE_MD_MARKER, COST_PER_RUN_USD };
