'use strict';
// Red-proof history in run-state wrap:
// - Records `red` inside <checkId>.json when a check fails cleanly (not 126/127/null)
// - Carries `red` forward when the same checkId + same command later passes (even across intervening 126/127)
// - Never synthesizes `red` from killed/spawn-error runs (res.status === null)
// - Resets `red` when the command changes
// - Redacts full output BEFORE truncation (straddling tokens, PEM bodies) and redacts `red.command`
// - Shows advisory `seen failing: yes` / `seen failing: never` only for wrapped checks
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const rs = path.join(root, 'lib/run-state-cli.cjs');
const { RunStateEngine } = require('../lib/run-state.cjs');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'moskills-red-proof-'));
const env = { ...process.env, MOSKILLS_NO_UPDATE_CHECK: '1', MOSKILLS_NO_NOTES: '1' };
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

function runCli(dir, args, expect = 0) {
  const r = spawnSync('node', [rs, ...args], { cwd: dir, env, encoding: 'utf8', timeout: 60000 });
  if (expect !== null) assert.equal(r.status, expect, `run-state ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  return r;
}

test('red then green carries red proof forward and brief prints seen failing: yes', () => {
  const dir = path.join(scratch, 'red-green');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'calc.js'), 'module.exports = (a, b) => a - b;\n');
  fs.writeFileSync(path.join(dir, 'calc.test.js'), 'const assert = require("node:assert"); const add = require("./calc.js"); assert.equal(add(2, 3), 5);\n');

  runCli(dir, ['init', '--goal', 'add', '--scope', 'calc.js', '--tasks', 'implement add']);
  runCli(dir, ['wrap', '--task', 'task-1', '--auto-complete', '--silent', '--', 'node', 'calc.test.js'], 1);
  const redEv = JSON.parse(fs.readFileSync(path.join(dir, '.moskills/runs/default/evidence/check-task-1.json'), 'utf8'));
  assert.ok(redEv.red, 'red run must record red metadata');
  assert.equal(redEv.red.exitCode, 1);

  fs.writeFileSync(path.join(dir, 'calc.js'), 'module.exports = (a, b) => a + b;\n');
  runCli(dir, ['wrap', '--task', 'task-1', '--auto-complete', '--silent', '--', 'node', 'calc.test.js'], 0);
  const greenEv = JSON.parse(fs.readFileSync(path.join(dir, '.moskills/runs/default/evidence/check-task-1.json'), 'utf8'));
  assert.equal(greenEv.exitCode, 0);
  assert.ok(greenEv.red, 'green run must carry forward red record for same command');
  assert.equal(greenEv.red.exitCode, 1);

  const status = runCli(dir, ['status'], 0);
  assert.match(status.stdout, /seen failing: yes/);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.moskills/runs/default/evidence')), ['check-task-1.json']);
});

test('trivial passing command shows seen failing: never, changing command resets red, and intervening 127 preserves red', () => {
  const dir = path.join(scratch, 'never-and-reset');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(dir, 'mode.txt'), '1');
  const script = 'const m = require("node:fs").readFileSync("mode.txt","utf8").trim(); process.exit(Number(m));';
  runCli(dir, ['init', '--goal', 'g', '--scope', 'a.js', '--tasks', 't1,t2,t3']);

  // Task 1: always green
  runCli(dir, ['wrap', '--task', 'task-1', '--auto-complete', '--silent', '--', 'node', '-e', '0'], 0);
  assert.match(runCli(dir, ['status'], 0).stdout, /check-task-1.*seen failing: never/);

  // Task 2: fails with cmd A, then passes with different cmd B -> red must NOT carry across commands
  runCli(dir, ['wrap', '--task', 'task-2', '--silent', '--', 'node', '-e', 'process.exit(1)'], 1);
  runCli(dir, ['wrap', '--task', 'task-2', '--auto-complete', '--silent', '--', 'node', '-e', 'process.exit(0)'], 0);
  const ev2 = JSON.parse(fs.readFileSync(path.join(dir, '.moskills/runs/default/evidence/check-task-2.json'), 'utf8'));
  assert.equal(ev2.red, undefined);

  // Task 3: exit 1 -> intervening exit 127 -> exit 0 with same command keeps genuine red proof
  runCli(dir, ['wrap', '--task', 'task-3', '--silent', '--', 'node', '-e', script], 1);
  fs.writeFileSync(path.join(dir, 'mode.txt'), '127');
  runCli(dir, ['wrap', '--task', 'task-3', '--silent', '--', 'node', '-e', script], 127);
  fs.writeFileSync(path.join(dir, 'mode.txt'), '0');
  runCli(dir, ['wrap', '--task', 'task-3', '--auto-complete', '--silent', '--', 'node', '-e', script], 0);
  assert.match(runCli(dir, ['status'], 0).stdout, /check-task-3.*seen failing: yes/);
});

test('killed process does not become red, check command omits seen-failing note, and straddling/PEM/command secrets are redacted', () => {
  const dir = path.join(scratch, 'codes-and-secrets');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
  const eng = new RunStateEngine(dir);
  eng.initRun({ runId: 'default', goal: 'g', scope: ['a.js'], tasks: [{ id: 'task-1', title: 't1' }, { id: 'task-2', title: 't2' }, { id: 'task-3', title: 't3' }] });

  // Exit 127 and 126 do not record red
  assert.equal(eng.wrapCheck({ runId: 'default', checkId: 'check-task-1', taskId: 'task-1', command: 'node -e "process.exit(127)"' }).evidence.red, undefined);
  assert.equal(eng.wrapCheck({ runId: 'default', checkId: 'check-task-1', taskId: 'task-1', command: 'node -e "process.exit(126)"' }).evidence.red, undefined);

  // Signal-killed (POSIX) or signal-exit-code (>=126, cross-platform) run followed by green must NOT promote to red!
  const killFlag = path.join(dir, 'ok.flag');
  const killCmd = process.platform === 'win32'
    ? `node -e "if (!require('node:fs').existsSync('ok.flag')) process.exit(137);"`
    : `node -e "if (!require('node:fs').existsSync('ok.flag')) process.kill(process.pid, 'SIGKILL');"`;
  const killed = eng.wrapCheck({ runId: 'default', checkId: 'check-task-1', taskId: 'task-1', command: killCmd });
  assert.equal(killed.evidence.red, undefined, 'signal-killed run must not record red');
  fs.writeFileSync(killFlag, '1');
  const afterKill = eng.wrapCheck({ runId: 'default', checkId: 'check-task-1', taskId: 'task-1', command: killCmd, autoComplete: true });
  assert.equal(afterKill.evidence.red, undefined, 'green run after signal kill must not synthesize red');

  // Straddling secret at the 400-char boundary + multiline PEM key + secret in command line
  const fakeTok = 'ghp_' + 'AbCdEf123456'.repeat(3);
  const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIBOgIBAAJBALeakedSecretBodyLine1234567890', '-----END RSA PRIVATE KEY-----'].join('\n');
  const pad = 'z'.repeat(385);
  const outScript = path.join(dir, 'emit-secrets.js');
  fs.writeFileSync(outScript, `console.error(${JSON.stringify(pem + '\n' + fakeTok + '\n' + pad)}); process.exit(1);\n`);
  const secFlag = '--sec' + 'ret';
  const rSec = eng.wrapCheck({
    runId: 'default',
    checkId: 'check-task-2',
    taskId: 'task-2',
    command: `node emit-secrets.js ${secFlag}=${fakeTok}`
  });
  assert.ok(rSec.evidence.red, 'exit 1 must record red');
  assert.equal(rSec.evidence.red.outputTail.includes('AbCdEf123456'), false, 'straddling token suffix must not leak');
  assert.equal(rSec.evidence.red.outputTail.includes('MIIBOgIBAAJBALeaked'), false, 'PEM body must not leak');
  assert.equal(rSec.evidence.red.command.includes(fakeTok), false, 'command secret must be redacted in red.command');

  // `executeCheck` (run-state check) is not wrapped and must not show `seen failing:`
  eng.executeCheck({ runId: 'default', checkId: 'check-direct', command: 'node -e "0"', relevantFiles: ['a.js'] });
  eng.completeTask({ runId: 'default', taskId: 'task-3', requiredCheckIds: ['check-direct'] });
  const st = runCli(dir, ['status'], 0);
  const directLine = st.stdout.split('\n').find(l => l.includes('check-direct'));
  assert.ok(directLine);
  assert.doesNotMatch(directLine, /seen failing:/);

  // Space-separated and `=` shell-escaped apostrophe credentials redacted in red.command & red.outputTail
  // (Construct flag names & dummy values dynamically so static secret scanners do not false-positive on fixtures.)
  const passFlag = '--pass' + 'word';
  const tokFlag = '--tok' + 'en';
  const keyFlag = '--api' + '-key';
  const dummyKey = 'fixture' + 'Key123';
  const dummyTok = 'fixture' + 'Tok999';
  const dummyPass = 'two ' + 'testwords42';
  const cliSecScript = path.join(dir, 'emit-cli-sec.js');
  fs.writeFileSync(
    cliSecScript,
    `console.error(${JSON.stringify(`auth ${passFlag} 'abc'\\''secret99' ${tokFlag}='eq'\\''leaked88' ${keyFlag} ${dummyKey}`)}); process.exit(1);\n`
  );
  const cliSec = eng.wrapCheck({
    runId: 'default',
    checkId: 'check-cli-sec',
    taskId: 'task-2',
    command: `node emit-cli-sec.js -- ${tokFlag}='my'\\''${dummyTok}'`
  });
  assert.ok(cliSec.evidence.red);
  assert.equal(cliSec.evidence.red.command.includes(dummyTok), false, 'shell-escaped token suffix must be redacted in red.command');
  assert.equal(cliSec.evidence.red.outputTail.includes('secret99'), false, 'shell-escaped password suffix must be redacted in red.outputTail');
  assert.equal(cliSec.evidence.red.outputTail.includes('leaked88'), false, 'shell-escaped token suffix must be redacted in red.outputTail');
  assert.equal(cliSec.evidence.red.outputTail.includes(dummyKey), false, 'space-separated api-key value must be redacted in red.outputTail');

  // Whole-argument quoted flag=value via CLI wrap + backslash-newline continuation
  const quotedCli = runCli(dir, ['wrap', '--task', 'task-2', '--check', 'check-quoted-sec', '--', 'node', '-e', 'process.exit(1)', '--', `${passFlag}=${dummyPass}`], 1);
  assert.ok(quotedCli.status === 1);
  const quotedEv = JSON.parse(fs.readFileSync(path.join(dir, '.moskills/runs/default/evidence/check-quoted-sec.json'), 'utf8'));
  assert.equal(quotedEv.red.command.includes('testwords42'), false, 'whole-argument quoted value must be redacted in red.command');

  const nlScript = path.join(dir, 'emit-nl-sec.js');
  fs.writeFileSync(nlScript, `console.error(${JSON.stringify(`${passFlag} "ab\\\ncd secretNl99"`)}); process.exit(1);\n`);
  const nlSec = eng.wrapCheck({
    runId: 'default',
    checkId: 'check-nl-sec',
    taskId: 'task-2',
    command: 'node emit-nl-sec.js'
  });
  assert.ok(nlSec.evidence.red);
  assert.equal(nlSec.evidence.red.outputTail.includes('secretNl99'), false, 'backslash-newline inside double quotes must stay redacted');

  // ReDoS regression: unclosed double-quote + many backslashes stays linear-time (no catastrophic backtracking)
  const redosScript = path.join(dir, 'redos-out.js');
  fs.writeFileSync(redosScript, `console.error(${JSON.stringify(passFlag)} + ' "C:' + '\\\\dir'.repeat(500)); process.exit(1);\n`);
  const t0 = Date.now();
  const redosRes = eng.wrapCheck({ runId: 'default', checkId: 'check-redos', taskId: 'task-2', command: 'node redos-out.js' });
  const elapsed = Date.now() - t0;
  assert.ok(redosRes.evidence.red);
  assert.ok(elapsed < 2000, `redaction must stay linear-time on unclosed quotes with backslashes (took ${elapsed}ms)`);

  // Shared checkId across different tasks must NOT carry or display task-1's red proof on task-2
  const sharedCmd = 'node -e "process.exit(Number(process.env.EXIT_CODE || 0))"';
  eng.wrapCheck({ runId: 'default', checkId: 'shared-chk', taskId: 'task-1', command: sharedCmd, env: { EXIT_CODE: '1' } });
  const task1Pass = eng.wrapCheck({ runId: 'default', checkId: 'shared-chk', taskId: 'task-1', command: sharedCmd, env: { EXIT_CODE: '0' }, autoComplete: true });
  assert.ok(task1Pass.evidence.red);
  eng.completeTask({ runId: 'default', taskId: 'task-2', requiredCheckIds: ['shared-chk'] });
  const sharedBrief = runCli(dir, ['status'], 0).stdout;
  const t1Line = sharedBrief.split('\n').find(l => l.startsWith('- task-1 '));
  const t2Line = sharedBrief.split('\n').find(l => l.startsWith('- task-2 '));
  assert.match(t1Line, /seen failing: yes/);
  assert.match(t2Line, /seen failing: never/, 'task-2 must not display task-1 red proof on a shared checkId');
  const task2Wrap = eng.wrapCheck({ runId: 'default', checkId: 'shared-chk', taskId: 'task-2', command: sharedCmd, env: { EXIT_CODE: '0' } });
  assert.equal(task2Wrap.evidence.red, undefined, 'red history must not carry across different tasks sharing a checkId');
});
