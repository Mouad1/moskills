'use strict';
// docs/roadmap.md: the ordered steps of the product, and how far each one is.
// People own the table; this module checks it and draws it:
//   | # | Step | State | When | Next | Needs | Rules |
// It owns only the generated block between the markers and the picture beside
// the file. Both come from committed files alone, so CI gets the same result.
// Usage: node roadmap.cjs <init|check|draw> [--target <dir>] [--file <path>] [--json]
const fs = require('node:fs');
const path = require('node:path');
const { readRules, ID } = require('./rules-file.cjs');

const BEGIN = '<!-- moskills:roadmap:begin -->';
const END = '<!-- moskills:roadmap:end -->';
const COLORS = { done: '#b2f2bb', building: '#a5d8ff', partly: '#ffec99', todo: '#ffc9c9', waiting: '#f1f3f5' };
const STATES = Object.keys(COLORS);
const NO_VALUE = /^(?:|-|–|—|none|none yet|todo|tbd)$/i;

const unix = text => String(text).replace(/\r\n/g, '\n');
const cells = line => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  .split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
const list = text => (NO_VALUE.test(text) ? [] : text.split(',').map(s => s.trim().replace(/^`|`$/g, '')).filter(Boolean));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The generated block as [start, end], or null. Throws on a half block: a
// rewrite there could remove text that a person wrote.
function blockRange(text) {
  const b = text.indexOf(BEGIN);
  const e = text.indexOf(END);
  if (b === -1 && e === -1) return null;
  if (b === -1 || e < b || text.indexOf(BEGIN, b + 1) !== -1 || text.indexOf(END, e + 1) !== -1) {
    throw new Error(`the generated block is damaged: keep one "${BEGIN}" line, then one "${END}" line`);
  }
  return [b, e + END.length];
}

// "APP-1, APP-4..APP-6" -> APP-1, APP-4, APP-5, APP-6
function ruleIds(text) {
  const ids = [];
  const bad = [];
  for (const part of list(text)) {
    const m = part.match(/^([A-Z][A-Z0-9]*-)(\d+)\s*\.\.\s*([A-Z][A-Z0-9]*-)(\d+)$/);
    if (m && m[1] === m[3] && Number(m[2]) <= Number(m[4]) && Number(m[4]) - Number(m[2]) < 1000) {
      for (let n = Number(m[2]); n <= Number(m[4]); n++) ids.push(m[1] + String(n).padStart(m[2].length, '0'));
    } else if (ID.test(part)) ids.push(part);
    else bad.push(part);
  }
  return { ids, bad };
}

// Steps of every table that has a Step and a State column. Null: no such table.
function parseRoadmap(source) {
  let text = unix(source);
  const range = blockRange(text);
  if (range) text = text.slice(0, range[0]) + text.slice(range[1]);
  const steps = [];
  let found = false;
  let header = null;
  let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) { fence = !fence; header = null; continue; }
    if (fence || !line.trim().startsWith('|')) { header = null; continue; }
    const row = cells(line);
    if (!header) {
      header = row.map(h => h.toLowerCase());
      if (header.includes('step') && header.includes('state')) found = true;
      continue;
    }
    if (!header.includes('step') || !header.includes('state') || row.every(c => /^:?-+:?$/.test(c))) continue;
    const get = name => row[header.indexOf(name)] || '';
    const rules = ruleIds(get('rules'));
    steps.push({ id: get('#'), step: get('step'), state: get('state').toLowerCase(), when: get('when'),
      next: get('next'), needs: list(get('needs')), rules: rules.ids, badRules: rules.bad });
  }
  return found ? steps : null;
}

const hasCheck = rule => !NO_VALUE.test(rule.proof.replace(/^`|`$/g, ''));

// Proof status from the saved runs of this checkout; {} when there are none.
function runStatus(dir) {
  if (!fs.existsSync(path.join(dir, '.moskills', 'runs'))) return {};
  const { RunStateEngine } = require('./run-state.cjs');
  const { ruleMatrix } = require('./run-notes.cjs');
  const matrix = ruleMatrix(new RunStateEngine({ projectDir: dir, persistMigration: false })) || [];
  return Object.fromEntries(matrix.map(r => [r.id, r.status]));
}

function findCycle(steps) {
  const byId = new Map(steps.map(s => [s.id, s]));
  const state = new Map();
  const walk = (id, trail) => {
    if (state.get(id) === 'open') return [...trail.slice(trail.indexOf(id)), id];
    if (state.get(id) === 'closed' || !byId.has(id)) return null;
    state.set(id, 'open');
    for (const need of byId.get(id).needs) {
      const cycle = walk(need, [...trail, id]);
      if (cycle) return cycle;
    }
    state.set(id, 'closed');
    return null;
  };
  for (const s of steps) { const cycle = walk(s.id, []); if (cycle) return cycle; }
  return null;
}

// rules: readRules() rows, or null without docs/rules.md. status: runStatus().
function checkRoadmap(steps, { rules = null, status = {} } = {}) {
  const errors = [];
  const warnings = [];
  if (!steps.length) errors.push('the table has no step');
  const byId = new Map();
  for (const s of steps) {
    if (!s.id) errors.push(`"${s.step || 'a step'}" has no number in the # column`);
    else if (byId.has(s.id)) errors.push(`step ${s.id} is in the table twice`);
    else byId.set(s.id, s);
  }
  const known = new Map((rules || []).map(r => [r.id, r]));
  const owner = new Map();
  for (const s of steps) {
    const name = `step ${s.id || '?'}`;
    if (!s.step) errors.push(`${name} has no name`);
    if (!STATES.includes(s.state)) errors.push(`${name}: unknown state "${s.state}" (use ${STATES.join(', ')})`);
    if (s.state === 'waiting' && NO_VALUE.test(s.next)) errors.push(`${name} is waiting, but Next does not say for what`);
    if (['building', 'partly'].includes(s.state) && NO_VALUE.test(s.next)) warnings.push(`${name} is ${s.state}, but Next is empty`);
    for (const need of s.needs) {
      const other = byId.get(need);
      if (!other) errors.push(`${name} needs step ${need}, which is not in the table`);
      else if (s.state === 'done' && other.state !== 'done') errors.push(`${name} is done, but it needs step ${need}, which is ${other.state}`);
      else if (s.state === 'building' && ['todo', 'waiting'].includes(other.state)) errors.push(`${name} is building, but it needs step ${need}, which is ${other.state}`);
    }
    for (const bad of s.badRules) errors.push(`${name}: "${bad}" is not a rule ID (use APP-1 or APP-1..APP-4)`);
    if (s.rules.length && !rules) errors.push(`${name} names rules, but docs/rules.md does not exist`);
    if (rules && s.state === 'done' && !s.rules.length) warnings.push(`${name} is done, but no rule says what it must do`);
    for (const id of new Set(s.rules)) {
      if (owner.has(id)) errors.push(`${id} is in step ${owner.get(id)} and in ${name}; keep one`);
      else owner.set(id, s.id);
      if (!rules) continue;
      const rule = known.get(id);
      if (!rule) { errors.push(`${name} names ${id}, which is not in docs/rules.md`); continue; }
      if (s.state !== 'done' || rule.state === 'retired') continue;
      if (rule.state === 'draft') warnings.push(`${name} is done, but ${id} is still a draft`);
      if (!hasCheck(rule)) errors.push(`${name} is done, but ${id} has no check in its Proof column`);
      else if (['failing', 'stale'].includes(status[id])) errors.push(`${name} is done, but the proof of ${id} is ${status[id]}`);
    }
  }
  const cycle = findCycle(steps);
  if (cycle) errors.push(`steps need each other: ${cycle.join(' -> ')}`);
  const loose = (rules || []).filter(r => r.state === 'accepted' && !owner.has(r.id)).map(r => r.id);
  if (loose.length) {
    warnings.push(`${plural(loose.length, 'accepted rule')} in no step: ${loose.slice(0, 8).join(', ')}${loose.length > 8 ? ', ...' : ''}`);
  }
  return { errors, warnings };
}

function summary(steps, rules) {
  const known = new Map((rules || []).map(r => [r.id, r]));
  const counts = Object.fromEntries(STATES.map(s => [s, steps.filter(x => x.state === s).length]));
  const live = (rules || []).filter(r => r.state !== 'retired');
  const checked = s => {
    const own = [...new Set(s.rules)].map(id => known.get(id)).filter(r => r && r.state !== 'retired');
    return own.length ? `${own.filter(hasCheck).length} of ${own.length}` : '';
  };
  return { total: steps.length, counts, rules: live.length, rulesWithCheck: live.filter(hasCheck).length, checked };
}

function headline(sum) {
  const rest = STATES.slice(1).filter(s => sum.counts[s]).map(s => `${sum.counts[s]} ${s}`);
  const rules = sum.rules ? ` ${sum.rulesWithCheck} of ${plural(sum.rules, 'rule')} ${sum.rulesWithCheck === 1 ? 'has' : 'have'} a check.` : '';
  return `${sum.counts.done} of ${plural(sum.total, 'step')} done${rest.length ? ` (${rest.join(', ')})` : ''}.${rules}`;
}

function renderBlock(steps, rules, picture) {
  const text = s => `${s.id}. ${s.step}${NO_VALUE.test(s.next) ? '' : `: ${s.next}`}`;
  const lines = [headline(summary(steps, rules)), '', `![Roadmap: the steps and their state](${encodeURI(picture)})`];
  for (const [title, states] of [['In progress', ['building', 'partly']], ['Waiting', ['waiting']]]) {
    const rows = steps.filter(s => states.includes(s.state));
    if (rows.length) lines.push('', `**${title}**`, '', ...rows.map(s => `- ${text(s)}`));
  }
  return lines.join('\n');
}

const plain = s => String(s).replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<br\s*\/?>/gi, ' ').replace(/[`*]/g, '');
// Control characters are not allowed in XML, so they are removed first.
const xml = s => String(s).replace(/[\u0000-\u0008\u000B-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function wrap(text, width) {
  const max = Math.max(4, Math.floor(width / 7.4)); // about one 14px letter
  const lines = [''];
  for (let word of plain(text).split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last && last.length + 1 + word.length <= max) { lines[lines.length - 1] = `${last} ${word}`; continue; }
    if (last) lines.push('');
    while (word.length > max) { lines[lines.length - 1] = word.slice(0, max); word = word.slice(max); lines.push(''); }
    lines[lines.length - 1] = word;
  }
  return lines;
}

function renderSvg(steps, rules, title = 'Roadmap') {
  const sum = summary(steps, rules);
  const cols = [
    ['#', 48, s => s.id], ['Step', 300, s => s.step], ['State', 96, s => s.state], ['When', 100, s => s.when],
    ['Next', 340, s => s.next], ['Needs', 90, s => s.needs.join(', ')],
    ...(sum.rules ? [['Rules with a check', 150, s => sum.checked(s)]] : []),
  ];
  const width = cols.reduce((w, c) => w + c[1], 0) + 40;
  const out = [];
  let y = 104;
  const put = (x, top, lines, attrs = '') => lines.forEach((l, i) =>
    l && out.push(`<text x="${x + 10}" y="${top + 21 + i * 19}"${attrs}>${xml(l)}</text>`));
  let x = 20;
  out.push(`<rect x="20" y="${y}" width="${width - 40}" height="32" fill="#1e1e1e"/>`);
  for (const [name, w] of cols) { put(x, y, [name], ' fill="#ffffff" font-weight="600"'); x += w; }
  y += 32;
  for (const s of steps) {
    const texts = cols.map(([, w, get]) => wrap(get(s), w - 20));
    const h = Math.max(...texts.map(t => t.length)) * 19 + 13;
    x = 20;
    cols.forEach(([name, w], i) => {
      const fill = name === 'State' ? COLORS[s.state] || '#ffffff' : '#ffffff';
      out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="#ced4da"/>`);
      put(x, y, texts[i], name === 'State' ? ' font-weight="600"' : '');
      x += w;
    });
    y += h;
  }
  const label = headline(sum);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${y + 20}" width="${width}" height="${y + 20}" role="img" aria-labelledby="t d" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" fill="#1e1e1e">`,
    `<title id="t">${xml(plain(title))}</title>`, `<desc id="d">${xml(label)}</desc>`,
    '<!-- Generated by `moskills roadmap draw`. Edit the table in the Markdown file, not this picture. -->',
    `<rect width="${width}" height="${y + 20}" fill="#ffffff"/>`,
    `<text x="20" y="46" font-size="26" font-weight="700">${xml(plain(title))}</text>`,
    `<text x="20" y="76" font-size="16">${xml(label)}</text>`, ...out, '</svg>', '',
  ].join('\n');
}

const SKELETON = `# Roadmap

One table for the whole product: each step, its state, and what comes next.
Edit the table. Then run \`moskills roadmap draw\` and \`moskills roadmap check\`.

- **State:** \`done\`, \`building\`, \`partly\`, \`todo\` or \`waiting\`. A \`waiting\` step says in Next what it waits for.
- **Needs:** the numbers of the steps that come first.
- **Rules:** the IDs from \`docs/rules.md\` that this step must obey, for example \`APP-1, APP-4..APP-6\`. A rule is in one step only.

## Steps

| # | Step | State | When | Next | Needs | Rules |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | <first result that a user can see> | todo | now | <next action> | | |
| 2 | <second result> | todo | later | | 1 | |

## Overview

${BEGIN}
${END}
`;

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--json' || k === '--help') a[k.slice(2)] = true;
    else if (k === '-h') a.help = true;
    else if (k === '--target' || k === '--file') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${k} needs a value`);
      a[k.slice(2)] = argv[++i];
    } else if (k.startsWith('-')) throw new Error(`unknown option ${k}`);
    else a._.push(k);
  }
  return a;
}

const HELP = `moskills roadmap: the steps of the product in one table (docs/roadmap.md), checked and drawn

Commands:
  init     Write a docs/roadmap.md skeleton (never overwrites)
  draw     Update the overview in the file and the coloured picture beside it (docs/roadmap.svg)
  check    Exit 1 when the table is wrong or the picture is old. A step is not "done" while
           one of its rules has no check, or while it needs an unfinished step

Options:
  --target <dir>   Project directory (default: current)
  --file <path>    Roadmap file (default: docs/roadmap.md); the picture has the same name
  --json           check: print the result as JSON
`;

function run(argv) {
  const a = parseArgs(argv);
  const cmd = a._[0];
  if (!cmd || cmd === 'help' || a.help) { process.stdout.write(HELP); return 0; }
  if (!['init', 'draw', 'check'].includes(cmd)) throw new Error(`unknown command '${cmd}'. Run: moskills roadmap help`);
  const dir = path.resolve(a.target || '.');
  const file = path.resolve(dir, a.file || path.join('docs', 'roadmap.md'));
  if (!/\.md$/i.test(file)) throw new Error('--file must be a Markdown file (.md)');
  const rel = path.relative(dir, file).split(path.sep).join('/');
  const picture = file.replace(/\.md$/i, '.svg');
  const pictureName = path.basename(picture);
  if (cmd === 'init') {
    if (fs.existsSync(file)) throw new Error(`${rel} already exists; add the table to it, or use --file <path>`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, SKELETON, { flag: 'wx' });
    process.stdout.write(`Wrote ${rel}. Fill in the steps, then run: moskills roadmap draw\n`);
    return 0;
  }
  if (!fs.existsSync(file)) throw new Error(`no ${rel} here. Start one with: moskills roadmap init`);
  const source = fs.readFileSync(file, 'utf8');
  const steps = parseRoadmap(source);
  if (!steps) throw new Error(`${rel} has no table with a Step and a State column. Example: moskills roadmap init --file docs/steps.md`);
  const rules = readRules(dir);
  const text = unix(source);
  const range = blockRange(text);
  const block = `${BEGIN}\n${renderBlock(steps, rules, pictureName)}\n${END}`;
  const nextText = range ? text.slice(0, range[0]) + block + text.slice(range[1])
    : `${text.replace(/\n*$/, '\n')}\n## Overview\n\n${block}\n`;
  const heading = text.match(/^#\s+(.+?)\s*$/m);
  const svg = renderSvg(steps, rules, heading ? heading[1] : 'Roadmap');
  const count = headline(summary(steps, rules));

  if (cmd === 'draw') {
    // Another picture with this name is not ours to replace.
    if (fs.existsSync(picture) && !fs.readFileSync(picture, 'utf8').includes('Generated by `moskills roadmap draw`')) {
      throw new Error(`${pictureName} exists and was not made by this command; move it or use --file <path>`);
    }
    if (nextText !== text) fs.writeFileSync(file, source.includes('\r\n') ? nextText.replace(/\n/g, '\r\n') : nextText);
    fs.writeFileSync(picture, svg);
    process.stdout.write(`${rel}: ${count}\nPicture: ${path.relative(dir, picture).split(path.sep).join('/')}\n`);
    return 0;
  }
  const result = checkRoadmap(steps, { rules, status: runStatus(dir) });
  const drawn = fs.existsSync(picture) && unix(fs.readFileSync(picture, 'utf8')) === svg;
  if (!drawn || nextText !== text) result.errors.push('the overview or the picture is old; run: moskills roadmap draw');
  if (a.json) {
    const { counts, total } = summary(steps, rules);
    process.stdout.write(JSON.stringify({ file: rel, ...result, total, counts }, null, 2) + '\n');
  } else {
    process.stdout.write(`${rel}: ${result.errors.length ? plural(result.errors.length, 'error') : `OK. ${count}`}\n`
      + result.errors.map(e => `  - ${e}\n`).join('') + result.warnings.map(w => `  ! ${w}\n`).join(''));
  }
  return result.errors.length ? 1 : 0;
}

function main(argv) {
  try { return run(argv); } catch (err) {
    process.stderr.write(`moskills roadmap: ${err.message}\n`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { parseRoadmap, checkRoadmap, renderBlock, renderSvg, summary, SKELETON, STATES, BEGIN, END, main };
