'use strict';
// Contracts inspect report structure only. No project configuration, network,
// run-state writes or report content in diagnostics.
const fs = require('node:fs');

const fields = {
  'align-intent': ['Input', 'Action', 'Output', 'Success', 'Non-goals', 'Risks'],
  checkpoint: ['Date / scope', 'Changed files / why', 'Checks and observed evidence',
    'Gates / review passes / unresolved findings', 'Finished', 'Still not done', 'Blocker / exact next action'],
  diagnose: ['Symptom', 'Reproduction', 'Evidence', 'Root Cause', 'Fix', 'Verification'],
  'diff-review': ['Verdict', 'Scope', 'Limitations'],
  gatekeeper: ['Scope checked', 'Gates', 'Finished', 'Still not done', 'Human Check', 'Limitations / next action'],
  handoff: ['Intended result', 'Branch / changed files', 'Prerequisites satisfied', 'Decisions',
    'Commands run and observed evidence', 'Blockers', 'Exact next step'],
  learn: ['Context', 'Mistake', 'Rule', 'Seen', 'Scope'],
  'shared-language': ['Term', 'Meaning', 'Use When', 'Avoid Saying', 'Code Names', 'Example'],
  'system-map': ['View', 'Scope', 'Modules', 'Data Flow', 'External Dependencies', 'Risk Areas', 'Recommended Change Boundary'],
  'writing-skills': ['Skill', 'Baseline', 'Trigger cases', 'Tests', 'Not verified'],
};
const lesson = { choices: { Scope: ['project', 'stack', 'universal', 'personal'] }, positiveInteger: 'Seen' };
const review = {
  verdicts: ['findings', 'clear', 'empty', 'unavailable'],
  perFinding: ['Finding', 'Trigger', 'Failure', 'Impact', 'Regression test'],
  withoutFindings: ['Evidence'],
  location: 'file:line or file:?',
};

function schema(skill) {
  if (!Object.hasOwn(fields, skill)) throw new Error('Unknown skill contract. Run moskills contract list.');
  return { version: 1, skill, required: fields[skill], ...(skill === 'diff-review' ? review : skill === 'learn' ? lesson : {}) };
}

const blank = /^(?:[\s._*?…-]*|todo|tbd|<[^>]+>|\[fill in\])$/i;
const absent = /^(?:none|n\/a|not applicable|unknown)[.!]?$/i;
function check(skill, text) {
  const spec = schema(skill);
  const errors = new Set();
  const labels = [...spec.required, ...(spec.perFinding || []), ...(spec.withoutFindings || [])];
  const main = new Map();
  const groups = [];
  let fence = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // Ignore examples in code fences. Review replies must contain only fields.
    if (fence) {
      if (line.startsWith(fence) && !line.replace(/^`+|^~+/, '').trim()) fence = '';
      continue;
    }
    const start = line.match(/^(?:`{3,}|~{3,})/);
    if (start) {
      fence = start[0];
      if (spec.perFinding) errors.add('Remove code fences.');
      continue;
    }
    const normalized = spec.perFinding ? line : line.replace(/^[-*] +/, '').replace(/^\*\*([^*]+?)\*\*/, '$1');
    const colon = normalized.indexOf(':');
    const label = normalized.slice(0, colon);
    if (colon < 1 || !labels.includes(label)) {
      if (spec.perFinding) errors.add('Use one plain report field per line.');
      continue;
    }
    const value = normalized.slice(colon + 1).trim();
    let target = main;
    if (spec.perFinding?.includes(label)) {
      if (label === 'Finding') groups.push(new Map());
      target = groups.at(-1);
      if (!target) {
        errors.add('Start each finding with Finding: file:line.');
        continue;
      }
    }
    if (target.has(label)) errors.add('Duplicate field: ' + label);
    if (blank.test(value)) errors.add('Empty field: ' + label);
    target.set(label, value);
  }
  for (const key of spec.required) if (!main.has(key)) errors.add('Missing field: ' + key);
  if (spec.positiveInteger && !/^[1-9]\d*$/.test(main.get(spec.positiveInteger))) {
    errors.add(spec.positiveInteger + ' must be a positive integer.');
  }
  for (const [label, choices] of Object.entries(spec.choices || {})) {
    if (!choices.includes(main.get(label))) errors.add(label + ' must be one of ' + choices.join(', ') + '.');
  }
  const result = { version: spec.version, skill };
  if (spec.perFinding) {
    const verdict = main.get('Verdict');
    result.verdict = spec.verdicts.includes(verdict) ? verdict : null;
    result.findings = groups.length;
    if (!result.verdict) errors.add('Verdict must be findings, clear, empty or unavailable.');
    if (absent.test(main.get('Scope'))) errors.add('Identify the reviewed scope.');
    if (verdict === 'findings') {
      if (!groups.length) errors.add('Include at least one Finding.');
      if (main.has('Evidence')) errors.add('Use the finding fields instead of Evidence.');
      for (const [i, group] of groups.entries()) {
        for (const key of spec.perFinding) {
          if (!group.has(key) || absent.test(group.get(key))) errors.add('Finding ' + (i + 1) + ' needs ' + key + '.');
        }
        if (!/^.+:(?:[1-9]\d*|\?)$/.test(group.get('Finding'))) errors.add('Use Finding: file:line or file:?.');
      }
    } else {
      if (groups.length) errors.add('Only a findings verdict can include findings.');
      if (!main.has('Evidence') || absent.test(main.get('Evidence'))) errors.add('Explain the verdict under Evidence.');
      if (verdict === 'unavailable' && absent.test(main.get('Limitations'))) errors.add('Name the missing input under Limitations.');
    }
  }
  return { ...result, ok: errors.size === 0, errors: [...errors] };
}

const usage = `moskills contract list [--json]
moskills contract show <skill> [--json]
moskills contract check <skill> [file|-] [--json]
Checks one report or entry. Omit the file to read stdin.`;

function stop(skill) {
  if (process.env.MOSKILLS_SKILL_CONTRACTS !== '1' || skill !== 'diff-review') return;
  let event;
  try { event = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  if (event?.hook_event_name !== 'Stop' || event.stop_hook_active !== false ||
      typeof event.last_assistant_message !== 'string') return;
  const report = check(skill, event.last_assistant_message);
  if (!report.ok) {
    const reason = 'Reformat the review once. Keep the facts unchanged. ' + report.errors.slice(0, 6).join(' ');
    console.log(JSON.stringify({ decision: 'block', reason }));
  }
}

function main(argv) {
  const json = argv.includes('--json');
  const args = argv.filter(arg => arg !== '--json');
  const [action, skill, file] = args;
  if (args.some(arg => arg.startsWith('-') && arg !== '-' && arg !== '--help' && arg !== '-h')) throw new Error(usage);
  if (args.length === 1 && ['--help', '-h', 'help'].includes(action)) return console.log(usage);
  if (action === 'stop' && args.length === 2) return stop(skill);
  if (action === 'list' && args.length === 1) {
    const names = Object.keys(fields);
    return console.log(json ? JSON.stringify(names) : names.join('\n'));
  }
  if (action === 'show' && args.length === 2) {
    const spec = schema(skill);
    if (json) return console.log(JSON.stringify(spec));
    console.log(skill + ' v' + spec.version + '\n' + spec.required.map(k => k + ':').join('\n'));
    if (spec.positiveInteger) console.log('Positive integer: ' + spec.positiveInteger);
    for (const [label, choices] of Object.entries(spec.choices || {})) console.log(label + ' choices: ' + choices.join(', '));
    if (spec.perFinding) {
      console.log('Verdicts: ' + spec.verdicts.join(', '));
      console.log('Repeat per finding: ' + spec.perFinding.join(', ') + ' (' + spec.location + ')');
      console.log('Other verdicts require: ' + spec.withoutFindings.join(', '));
    }
    return;
  }
  if (action !== 'check' || args.length < 2 || args.length > 3) throw new Error(usage);
  schema(skill); // Reject an unknown contract before waiting on stdin.
  const input = fs.readFileSync(file && file !== '-' ? file : 0, 'utf8');
  const result = check(skill, input);
  if (json) console.log(JSON.stringify(result));
  else if (result.ok) console.log(skill + ' contract OK');
  else console.error(result.errors.join('\n'));
  if (!result.ok) process.exitCode = 1;
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (err) { console.error(err.message); process.exitCode = 2; }
}
module.exports = { check, schema };
