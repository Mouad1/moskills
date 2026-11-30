'use strict';
// The driver: the skill pack that does the work of the stages in a project.
// A project saves it as "driver" in .moskills.json: moskills, superpowers or
// ask (ask the user at each stage). With nothing saved, the driver is moskills.
// When superpowers is installed too and nothing is saved, the session start
// tells the agent to ask the user once and save the answer.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { installed } = require('./profile.cjs');

const DRIVERS = ['moskills', 'superpowers', 'ask'];
const OTHER_PACK = 'superpowers';

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function manifestFile(projectDir) { return path.join(projectDir, '.moskills.json'); }
function configDirDefault() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// The saved driver, or null when none is saved or the saved value is not valid.
function read(projectDir) {
  const v = readJson(manifestFile(projectDir), {}).driver;
  return DRIVERS.includes(v) ? v : null;
}

// Save the driver; every other field of .moskills.json stays as it is.
function set(projectDir, value) {
  if (!DRIVERS.includes(value)) throw new Error(`driver must be moskills, superpowers or ask (got: ${value})`);
  const file = manifestFile(projectDir);
  const manifest = readJson(file, null);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`no readable .moskills.json in ${projectDir}; run: moskills init`);
  }
  manifest.driver = value;
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// True when superpowers is installed for this project and no settings file switches it off.
// The closest settings file that names the plugin decides: project local, project, then user.
function otherPack(projectDir, configDir = configDirDefault()) {
  const key = Object.keys(installed(projectDir, configDir)).find((k) => k.split('@')[0] === OTHER_PACK);
  if (!key) return false;
  const files = [
    path.join(projectDir, '.claude', 'settings.local.json'),
    path.join(projectDir, '.claude', 'settings.json'),
    path.join(configDir, 'settings.json'),
  ];
  for (const f of files) {
    const on = (readJson(f, {}).enabledPlugins || {})[key];
    if (on === true || on === false) return on;
  }
  return true;
}

// The text for the session start, or '' when there is nothing to ask.
function question(projectDir, configDir = configDirDefault(), cli = 'moskills') {
  if (read(projectDir) || !otherPack(projectDir, configDir)) return '';
  return 'Two skill packs are installed here: moskills and superpowers. This project has no saved driver ' +
    '(the pack that does the work of the stages). Ask the user once, before the first non-trivial task: ' +
    '"Which pack does the work in this project: moskills, superpowers, or ask me at each stage?" ' +
    `Save the answer: ${cli} driver <moskills|superpowers|ask>. ` +
    'Until the user answers, the driver is moskills.';
}

function main(argv) {
  let target = process.cwd();
  let value;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') {
      if (i + 1 >= argv.length) { console.error('ERROR: --target requires a path'); return 1; }
      target = argv[++i];
    } else if (a === '--question') {
      value = a;
    } else if (a === '--help' || a === '-h' || a === 'help') {
      console.log('moskills driver [moskills|superpowers|ask] [--target <path>]');
      console.log('Show or save the skill pack that does the work of the stages in a project.');
      console.log('  moskills     the moskills skill does each stage (the default)');
      console.log('  superpowers  the superpowers helper does each stage; the moskills gates stay');
      console.log('  ask          the agent asks the user at each stage');
      return 0;
    } else if (a.startsWith('-')) {
      console.error(`ERROR: unknown option: ${a}`); return 1;
    } else if (value === undefined) {
      value = a;
    } else {
      console.error(`ERROR: unexpected argument: ${a}`); return 1;
    }
  }
  target = path.resolve(target);
  if (value === '--question') { // used by the session-start hook; never fails
    try {
      const q = question(target, undefined, process.env.MOSKILLS_CLI || 'moskills');
      if (q) console.log(q);
    } catch { /* silent */ }
    return 0;
  }
  try {
    if (value !== undefined) {
      set(target, value);
      console.log(`driver: ${value} (saved in .moskills.json)`);
      return 0;
    }
    const saved = read(target);
    console.log(saved ? `driver: ${saved}` : 'driver: moskills (default, no choice saved)');
    if (!saved && otherPack(target)) {
      console.log('superpowers is also installed. Save a choice: moskills driver <moskills|superpowers|ask>');
    }
    return 0;
  } catch (e) {
    console.error(`ERROR: ${e.message}`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { DRIVERS, read, set, otherPack, question };
