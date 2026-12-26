'use strict';
// Recheck the actual final replies from a local Claude plugin eval --keep-temp.
// Never evaluate the reported regexes or print any transcript content.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { check } = require('../lib/contracts.cjs');

function cases() {
  const dir = path.join(__dirname, 'review');
  return new Map(fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => {
    const source = fs.readFileSync(path.join(dir, d.name, 'case.yaml'), 'utf8');
    const name = source.match(/^name: ([\w-]+)$/m)?.[1];
    const expected = source.match(/^tags: \[review-behavior, (findings|clear|unavailable|empty)\]$/m)?.[1];
    if (!name || !expected) throw new Error('Review case needs a name and expected verdict: ' + d.name);
    return [name, expected];
  }));
}

function reply(tracePath) {
  const relative = path.relative(fs.realpathSync(os.tmpdir()), fs.realpathSync(tracePath)).split(path.sep).join('/');
  if (!/^claude-eval-[\w-]+\/out\/trace\.jsonl$/.test(relative)) throw new Error('Unexpected eval trace location');
  const lines = fs.readFileSync(tracePath, 'utf8').trim().split('\n');
  for (const line of lines.reverse()) {
    const event = JSON.parse(line);
    if (event.type !== 'assistant') continue;
    return event.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
  }
  return '';
}

function score(report, read = reply) {
  const expected = cases();
  if (report.partial || report.cases.length !== expected.size) throw new Error('Expected the complete review-behavior suite.');
  const result = { runs: 0, passed: 0, invalid: 0, seeded: 0, missed: 0, harmless: 0, falsePositives: 0, failures: [] };
  for (const c of report.cases) {
    const verdict = expected.get(c.name);
    if (!verdict || !c.arms.with.length) throw new Error('Missing, duplicate or unknown review case.');
    expected.delete(c.name);
    for (const [index, run] of c.arms.with.entries()) {
      const validation = check('diff-review', read(run.tracePath));
      result.runs++;
      if (!validation.ok) result.invalid++;
      if (verdict === 'findings') {
        result.seeded++;
        if (!validation.findings) result.missed++;
      } else if (verdict === 'clear') {
        result.harmless++;
        if (validation.findings) result.falsePositives++;
      }
      if (run.passed && !run.error && validation.ok && validation.verdict === verdict) result.passed++;
      else result.failures.push({ name: c.name, run: index + 1, expected: verdict, actual: validation.verdict,
        errors: validation.errors, failedGraders: run.graders.filter(g => !g.passed).map(g => g.name) });
    }
  }
  return result;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Expected a local aggregate-result.json from --keep-temp.');
    const summary = score(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
    console.log(JSON.stringify(summary, null, 2));
    if (summary.passed !== summary.runs) process.exitCode = 1;
  } catch (e) {
    console.error('Cannot score reviews. Check that the full suite ran with --keep-temp and traces still exist.');
    process.exitCode = 2;
  }
}
module.exports = { score, cases };
