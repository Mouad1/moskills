#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const input = process.argv.slice(2);
const args = [];
const helper = ['evolvebook', 'evolvebooks', 'run-state', 'dashboard', 'trace', 'design', 'roadmap', 'commit-gate', 'visual-flag', 'contract', 'ste-lint', 'release-notes', 'secret-scan', 'driver', 'fleet'].includes(input[0]);
let verbose = false;
for (let i = 0; i < input.length; i++) {
  if (helper) args.push(input[i]);
  else if (input[i] === '--verbose') verbose = true;
  else {
    args.push(input[i]);
    if (['--target', '--all'].includes(input[i]) && i + 1 < input.length) args.push(input[++i]);
  }
}
const help = `moskills — structured agent work, short answers.

  moskills init     Set up this project for Claude Code, Codex, OpenCode and compatible agents.
  moskills doctor   Check installed files and project readiness.
  moskills sync     Update project setup; preserve personal edits.
  moskills sync --local  Install or update only the files of this checkout that git ignores.
  moskills version  Show installed version.
  moskills version-check  Compare local, remote and published versions (--release <v>).
  moskills status   Show five advisory saved-note lines; --verbose adds install details.
  moskills driver [moskills|superpowers|ask]  Show or save the stage driver (--superpowers-off).
  moskills run-state <command>  Verifiable run progress and proof (init, check, resume, ...).
  moskills commit-gate  Refuse git commit when run proof is missing, failed, or stale.
  moskills visual-flag  Flag a UI edit so done asks for a look.
  moskills design <init|check|css>  Check design.md and export its tokens as CSS variables.
  moskills roadmap <init|check|draw>  Check the step table in docs/roadmap.md and draw it.
  moskills contract <list|show|check>  Check the required fields in one skill report.
  moskills ste-lint <file|dir>  Check Markdown against the STE80 writing rules.
  moskills release-notes [<version>]  GitHub release text from CHANGELOG.md (--check, --cut).
  moskills secret-scan  Refuse a commit that adds a secret (the git pre-commit hook runs it).
  moskills evolvebook <command> Create, use, link, or export a recurring-job guide.
  moskills dashboard [--panels <dir>]  Local dashboard of plug-in panels (127.0.0.1 only).
  moskills trace [--port <n>]  Realtime n8n-style Flow webview of agent and moskills steps.
  moskills fleet <sync|schedule> --registry <file|git URL>  One pull request per project that is behind npm latest.
  moskills plugin-autoupdate [--check]  Configure or inspect Claude plugin updates.

Options: --target <path>, --no-hooks (install no Git hook), --force, --verbose.
         --agents adds .agents/skills; --opencode adds native OpenCode V2
         commands and a soft-gate plugin (implies --agents).
         --no-opencode-plugin keeps the commands but skips that plugin.
         --antigravity adds native Antigravity rules (.agents/rules/) and
         lifecycle hooks (.agents/hooks.json) (implies --agents).
         --no-antigravity-hooks keeps rules and skills but skips hooks.json.
After setup, open your agent in this project and ask normally: "Fix this bug."
Update CLI: npm install -g moskills@latest. Remove CLI: npm uninstall -g moskills.
`;
if (!args.length || (!helper && (['help', '--help', '-h'].includes(args[0]) || args.includes('--help') || args.includes('-h')))) {
  process.stdout.write(help);
  process.exit(0);
}
if (['--version', '-v'].includes(args[0])) args[0] = 'version';
const command = args[0];
const { findShell, NODE_COMMANDS, NO_SHELL } = require('../lib/find-shell.cjs');
// Commands written in Node run directly: no shell needed, also on native Windows.
if (NODE_COMMANDS[command]) {
  const direct = spawnSync(process.execPath, [path.join(__dirname, '..', 'lib', NODE_COMMANDS[command]), ...args.slice(1)], {
    stdio: 'inherit', env: { ...process.env, MOSKILLS_DISTRIBUTION: 'npm' }
  });
  process.exit(direct.status === null ? 1 : direct.status);
}
if (command === 'status' && verbose) args.push('--verbose');
const blocked = ['setup', 'link', 'unlink', 'uninstall', 'self-update', 'schedule-update'];
if (blocked.includes(command)) {
  process.stderr.write(`moskills ${command} is unavailable in npm installs. Use moskills init for project setup; npm install -g moskills@latest to update; npm uninstall -g moskills to remove CLI.\n`);
  process.exit(1);
}
if (!['init', 'sync', 'doctor', 'notice', 'version', 'version-check', 'status', 'driver', 'evolvebook', 'evolvebooks', 'plugin-autoupdate', 'run-state', 'dashboard', 'trace', 'context', 'design', 'roadmap', 'commit-gate', 'visual-flag', 'contract', 'ste-lint', 'release-notes', 'secret-scan'].includes(command)) {
  process.stderr.write(`moskills: unknown command '${command}'. Run moskills --help.\n`);
  process.exit(1);
}
// sync --local changes no tracked file, so it takes no option to save and prints its own line.
const localSync = command === 'sync' && args.includes('--local');
// A new npm install turns on the other agents. A sync keeps the choice saved in .moskills.json.
if (command === 'init' && !args.includes('--agents')) args.push('--agents');
const shell = findShell();
if (!shell) {
  process.stderr.write(NO_SHELL);
  process.exit(1);
}
const spawnOpts = {
  encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, MOSKILLS_DISTRIBUTION: 'npm' }
};
// Hook commands read JSON on stdin. --help must not wait for that stream.
const hookStdin = command === 'commit-gate' || command === 'visual-flag';
const helpOnly = hookStdin && args.some(a => a === '--help' || a === '-h' || a === 'help');
if (hookStdin && !helpOnly) {
  if (process.stdin.isTTY) spawnOpts.stdio = ['inherit', 'pipe', 'pipe'];
  else spawnOpts.input = fs.readFileSync(0, 'utf8');
}
const result = spawnSync(shell, [path.join(__dirname, '..', 'moskills'), ...args], spawnOpts);
if (result.error) {
  process.stderr.write(`moskills could not start its shell (${shell}): ${result.error.message}\n${NO_SHELL}`);
  process.exit(1);
}
if (result.stderr) process.stderr.write(result.stderr);
if (verbose || localSync || result.status !== 0 || !['init', 'sync'].includes(command)) {
  if (result.stdout) process.stdout.write(result.stdout);
} else {
  const warnings = result.stdout.split('\n').filter(line => /^WARN:/.test(line));
  if (warnings.length) process.stdout.write(warnings.join('\n') + '\n');
  process.stdout.write(command === 'init'
    ? 'moskills ready. Open your agent in this project; ask normally.\n'
    : 'moskills synced. Run moskills doctor to check readiness.\n');
}
process.exitCode = result.status ?? (128 + (os.constants.signals[result.signal] || 1));
