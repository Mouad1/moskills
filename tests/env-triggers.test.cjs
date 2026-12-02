'use strict';
// The harness that replays trigger cases next to another plugin (evals/env-triggers.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const harness = path.join(__dirname, '..', 'evals', 'env-triggers.cjs');
const h = require(harness);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'env-triggers-test-'));
const aCase = (over = {}) => ({ name: 'c', tags: [], prompt: 'p', match: '"skill"\\s*:\\s*"(?:[\\w-]+:)?preview"', min: 1, max: Infinity, ...over });

test('loading the harness as a module runs nothing', () => {
  assert.equal(typeof h.grade, 'function');
  assert.equal(typeof h.args, 'function');
});

test('grade: a moskills skill that matches passes; another pack alone does not', () => {
  assert.equal(h.grade(aCase(), ['moskills:preview']), true);
  assert.equal(h.grade(aCase(), ['superpowers:brainstorming']), false);
});

test('grade with a forbidden pack: any skill of that pack fails the run, even when the moskills skill also ran', () => {
  const forbid = ['superpowers'];
  assert.equal(h.grade(aCase(), ['moskills:preview', 'superpowers:brainstorming'], forbid), false);
  assert.equal(h.grade(aCase(), ['moskills:preview'], forbid), true);
  // a "stay quiet" case (max 0) fails when the forbidden pack runs
  assert.equal(h.grade(aCase({ match: undefined, min: 0, max: 0 }), ['superpowers:brainstorming'], forbid), false);
  assert.equal(h.grade(aCase({ match: undefined, min: 0, max: 0 }), [], forbid), true);
  // without the option, the old behaviour holds
  assert.equal(h.grade(aCase({ match: undefined, min: 0, max: 0 }), ['superpowers:brainstorming']), true);
  // a pack name is matched whole: "superpowers-lite:x" is not "superpowers"
  assert.equal(h.grade(aCase(), ['moskills:preview', 'superpowers-lite:x'], forbid), true);
});

test('args: the new options are read', () => {
  const o = h.args(['--home', '/h', '--fail-on-pack', 'superpowers', '--project-settings', 's.json', '--claude-md', 'c.md', '--list']);
  assert.deepEqual(o.forbid, ['superpowers']);
  assert.equal(o.projectSettings, 's.json');
  assert.equal(o.claudeMd, 'c.md');
  assert.equal(o.list, true);
});

test('prepareCwd: copies the project settings into .claude/settings.local.json of the run folder', () => {
  const dir = tmp(), src = path.join(tmp(), 'off.json');
  fs.writeFileSync(src, '{"enabledPlugins":{"superpowers@claude-plugins-official":false}}');
  h.prepareCwd(dir, src);
  assert.equal(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf8'), fs.readFileSync(src, 'utf8'));
  const bare = tmp();
  h.prepareCwd(bare, undefined);
  assert.equal(fs.existsSync(path.join(bare, '.claude')), false);
});

test('prepareHome: writes the CLAUDE.md with a marker, and removes only a file it wrote', () => {
  const home = tmp(), src = path.join(tmp(), 'c.md');
  fs.writeFileSync(src, '# rules\nuse the skills\n');
  h.prepareHome(home, src);
  const file = path.join(home, '.claude', 'CLAUDE.md');
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(h.CLAUDE_MD_MARKER));
  assert.ok(text.includes('use the skills'));
  h.prepareHome(home, undefined);
  assert.equal(fs.existsSync(file), false);
  // a CLAUDE.md that the harness did not write is left alone
  fs.writeFileSync(file, 'mine\n');
  h.prepareHome(home, undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), 'mine\n');
});

test('--list prints the cases, the run count and a cost estimate, and runs nothing', () => {
  const cases = tmp();
  for (const [n, tags] of [['a-one', 'routing'], ['b-two', 'routing'], ['c-other', 'core']]) {
    fs.mkdirSync(path.join(cases, n));
    fs.writeFileSync(path.join(cases, n, 'case.yaml'), `name: ${n}\ntags: [${tags}]\nexecution:\n  prompt: "hello"\ngraders:\n  - name: g\n    input_match: 'x'\n`);
  }
  // PATH without `claude`: a real run would fail, a listing must not need it
  const res = spawnSync(process.execPath, [harness, '--home', tmp(), '--cases-dir', cases, '--tag', 'routing', '--runs', '3', '--list'],
    { encoding: 'utf8', env: { ...process.env, PATH: path.dirname(process.execPath) } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /a-one/);
  assert.match(res.stdout, /b-two/);
  assert.doesNotMatch(res.stdout, /c-other/);
  assert.match(res.stdout, /2 cases × 3 runs = 6 runs/);
  assert.match(res.stdout, /about \$0\.60/);
});

test('args: --standard is read, and is off by default', () => {
  assert.equal(h.args(['--home', '/h', '--standard']).standard, true);
  assert.equal(h.args(['--home', '/h']).standard, false);
});

test('prepareCwd with the standard: the run folder is a moskills project with the routing line and no saved driver', () => {
  const dir = tmp(), home = tmp();
  h.prepareCwd(dir, undefined, { standard: true, home });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.moskills.json'), 'utf8'));
  assert.equal(manifest.standard, 'moskills');
  assert.equal(manifest.driver, undefined, 'the default driver is measured, so none is saved');
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /Skill routing:/);
  assert.ok(fs.existsSync(path.join(dir, '.claude', 'STATE.md')));
  // the project settings still land next to the standard
  const both = tmp(), src = path.join(tmp(), 'off.json');
  fs.writeFileSync(src, '{"enabledPlugins":{}}');
  h.prepareCwd(both, src, { standard: true, home });
  assert.ok(fs.existsSync(path.join(both, '.moskills.json')));
  assert.equal(fs.readFileSync(path.join(both, '.claude', 'settings.local.json'), 'utf8'), '{"enabledPlugins":{}}');
});

test('prepareCwd without the standard leaves the run folder empty', () => {
  const dir = tmp();
  h.prepareCwd(dir, undefined, { standard: false, home: tmp() });
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---------- files of a case, earlier turns, thresholds ----------

const repo = path.join(__dirname, '..');
const assistant = skill => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill } }] } });
const result = cost => JSON.stringify({ type: 'result', total_cost_usd: cost });

test('args: --moskills and --min-pass are read', () => {
  const o = h.args(['--home', '/h', '--standard', '--moskills', '/repo', '--min-pass', '34']);
  assert.equal(o.moskills, '/repo');
  assert.equal(o.minPass, 34);
  assert.equal(h.args(['--home', '/h']).moskills, repo, 'the default CLI is this checkout');
});

test('prepareCwd with the standard: the files of the case land after the init', () => {
  const dir = tmp(), caseDir = tmp();
  fs.mkdirSync(path.join(caseDir, 'project', 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(caseDir, 'project', 'tasks', 'todo.md'), '## Agreed scope\n- Request / outcome: export\n');
  h.prepareCwd(dir, undefined, { standard: true, moskills: repo, home: tmp(), caseDir });
  assert.ok(fs.existsSync(path.join(dir, '.moskills.json')));
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /@\.claude\/standard\/base\.md/);
  assert.match(fs.readFileSync(path.join(dir, 'tasks', 'todo.md'), 'utf8'), /Request \/ outcome: export/, 'the case file replaces the seeded one');
});

test('readCase: earlier turns come from setup-prompts.txt next to the case', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'case.yaml'), 'name: c\ntags: [lead]\nexecution:\n  prompt: "build it"\ngraders:\n  - name: g\n    input_match: \'x\'\n');
  assert.deepEqual(h.readCase(path.join(dir, 'case.yaml')).setup, []);
  fs.writeFileSync(path.join(dir, 'setup-prompts.txt'), 'I have an idea.\n\n/compact\n');
  const c = h.readCase(path.join(dir, 'case.yaml'));
  assert.deepEqual(c.setup, ['I have an idea.', '/compact']);
  assert.equal(c.dir, dir);
});

test('parseStream: only the skills of the last prompt are graded; the cost covers each turn', () => {
  const lines = [
    JSON.stringify({ type: 'system', subtype: 'init', plugins: [{ name: 'moskills' }, { name: 'superpowers' }] }),
    assistant('superpowers:brainstorming'), result(0.1),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary' }), result(0.15),
    assistant('moskills:tdd'), result(0.3),
  ].join('\n');
  const out = h.parseStream(lines, 3);
  assert.deepEqual(out.skills, ['moskills:tdd']);
  assert.deepEqual(out.earlier, ['superpowers:brainstorming']);
  assert.equal(out.compacted, true);
  assert.equal(out.cost, 0.3, 'total_cost_usd is cumulative in one session');
  assert.deepEqual(out.plugins, ['moskills', 'superpowers']);
  // one prompt: every skill counts, as before
  assert.deepEqual(h.parseStream([assistant('moskills:preview'), result(0.1)].join('\n'), 1).skills, ['moskills:preview']);
  // the session stopped before the last prompt: an error, not a silent pass
  assert.match(h.parseStream([assistant('moskills:preview'), result(0.1)].join('\n'), 3).error, /1 of 3 prompts/);
});

test('ledBy: superpowers when one of its skills ran, else moskills, else none', () => {
  assert.equal(h.ledBy(['moskills:preview', 'superpowers:brainstorming']), 'superpowers');
  assert.equal(h.ledBy(['moskills:preview', 'frontend-design:frontend-design']), 'moskills');
  assert.equal(h.ledBy(['frontend-design:frontend-design']), 'none');
  assert.equal(h.ledBy([]), 'none');
});

test('a run with a stub claude: earlier turns go in as stream-json, --min-pass sets the exit code', () => {
  const cases = tmp(), bin = tmp(), log = path.join(tmp(), 'calls.log');
  fs.mkdirSync(path.join(cases, 'lead-x'));
  fs.writeFileSync(path.join(cases, 'lead-x', 'case.yaml'),
    'name: lead-x\ntags: [lead]\nexecution:\n  prompt: "build it"\ngraders:\n  - name: g\n    input_match: \'"skill"\\s*:\\s*"(?:moskills:)?tdd"\'\n');
  fs.writeFileSync(path.join(cases, 'lead-x', 'setup-prompts.txt'), 'an idea\n/compact\n');
  fs.mkdirSync(path.join(cases, 'lead-y'));
  fs.writeFileSync(path.join(cases, 'lead-y', 'case.yaml'),
    'name: lead-y\ntags: [lead]\nexecution:\n  prompt: "design it"\ngraders:\n  - name: g\n    input_match: \'"skill"\\s*:\\s*"(?:moskills:)?preview"\'\n');
  // The stub records its arguments and stdin. A plain prompt gets brainstorming. In a stream-json
  // session it answers each prompt when that prompt arrives, as Claude Code does: a prompt that is
  // sent before the result of the one before is lost (seen with `/compact`, Claude Code 2.1.332).
  const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const say = o => console.log(JSON.stringify(o));
const skill = s => say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: s } }] } });
const record = input => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), input, md: fs.existsSync('CLAUDE.md') }) + '\\n');
say({ type: 'system', subtype: 'init', plugins: [{ name: 'moskills' }, { name: 'superpowers' }] });
if (!process.argv.includes('--input-format')) {
  record(fs.readFileSync(0, 'utf8'));
  skill('superpowers:brainstorming'); say({ type: 'result', total_cost_usd: 0.1 });
} else {
  let seen = '', busy = false, cost = 0;
  const lines = [];
  process.stdin.on('data', (d) => {
    for (const line of String(d).split('\\n').filter(Boolean)) {
      seen += line + '\\n';
      if (busy) continue; // lost, like a prompt sent too early
      busy = true;
      lines.push(JSON.parse(line).message.content);
      setTimeout(() => {
        const text = lines[lines.length - 1];
        if (text === '/compact') say({ type: 'system', subtype: 'compact_boundary' });
        else skill(lines.length === 1 ? 'superpowers:brainstorming' : 'moskills:tdd');
        cost += 0.1;
        busy = false;
        say({ type: 'result', total_cost_usd: cost });
      }, 20);
    }
  });
  process.stdin.on('end', () => record(seen));
}
`;
  fs.writeFileSync(path.join(bin, 'claude'), stub, { mode: 0o755 });
  const run = extra => spawnSync(process.execPath, [harness, '--home', tmp(), '--cases-dir', cases, '--tag', 'lead', '--runs', '1',
    '--fail-on-pack', 'superpowers', '--standard', ...extra],
    { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` } });
  const res = run(['--min-pass', '1']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /\| lead-x \| 1 \/ 1 \|/);
  assert.match(res.stdout, /\| lead-y \| 0 \/ 1 \|/);
  assert.match(res.stdout, /led by: moskills 1, superpowers 1, no skill 0/);
  assert.match(res.stdout, /1 \/ 2 runs passed/);
  assert.equal(run(['--min-pass', '2']).status, 1);
  assert.equal(run([]).status, 1, 'without --min-pass every run must pass');
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const multi = calls.find(c => c.argv.includes('--input-format'));
  const turns = multi.input.trim().split('\n').map(l => JSON.parse(l).message.content);
  assert.deepEqual(turns, ['an idea', '/compact', 'build it']);
  assert.ok(calls.every(c => c.md), 'each run folder was initialised before claude started');
  assert.equal(calls.find(c => !c.argv.includes('--input-format')).input, 'design it');
});
