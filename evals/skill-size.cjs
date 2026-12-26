'use strict';
// Source size is reproducible offline. Hosts choose which fields to insert
// and which tokenizer to use, so this report deliberately counts bytes.
const fs = require('node:fs');
const path = require('node:path');
const { skills } = require('../.claude-plugin/plugin.json');

const args = process.argv.slice(2);
let json = false;
let limit = Infinity;
while (args.length) {
  const flag = args.shift();
  if (flag === '--json') json = true;
  else if (flag === '--max-frontmatter' && /^\d+$/.test(args[0]) && Number.isSafeInteger(Number(args[0]))) {
    limit = Number(args.shift());
  } else {
    console.error('Usage: npm run skill-size -- [--json] [--max-frontmatter <bytes>]');
    process.exit(2);
  }
}

const rows = skills.map(dir => {
  const name = path.basename(dir);
  const source = fs.readFileSync(path.resolve(__dirname, '..', dir, 'SKILL.md'), 'utf8');
  const header = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(source);
  if (!header) throw new Error('Missing frontmatter in ' + name);
  const frontmatter = Buffer.byteLength(header[0]);
  return { name, frontmatter, body: Buffer.byteLength(source) - frontmatter };
}).sort((a, b) => b.frontmatter - a.frontmatter);
const totals = { frontmatter: 0, body: 0 };
for (const row of rows) {
  totals.frontmatter += row.frontmatter;
  totals.body += row.body;
}
if (json) console.log(JSON.stringify({ skills: rows, totals }, null, 2));
else {
  console.log('SKILL.md bytes by skill');
  console.table([...rows, { name: 'Total', ...totals }]);
}
if (totals.frontmatter > limit) {
  console.error('Frontmatter exceeds the requested budget by ' + (totals.frontmatter - limit) + ' bytes.');
  process.exitCode = 1;
}
