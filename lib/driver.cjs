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

function packKey(projectDir, configDir) {
  return Object.keys(installed(projectDir, configDir)).find((k) => k.split('@')[0] === OTHER_PACK) || null;
}
function settingsFiles(projectDir, configDir) {
  return [
    path.join(projectDir, '.claude', 'settings.local.json'),
    path.join(projectDir, '.claude', 'settings.json'),
    path.join(configDir, 'settings.json'),
  ];
}

// superpowers in this project: 'absent' (not installed), 'off' (a settings file switches it off) or 'on'.
// The closest settings file that names the plugin decides: project local, project, then user.
function packState(projectDir, configDir = configDirDefault()) {
  const key = packKey(projectDir, configDir);
  if (!key) return 'absent';
  for (const f of settingsFiles(projectDir, configDir)) {
    const on = (readJson(f, {}).enabledPlugins || {})[key];
    if (on === true || on === false) return on ? 'on' : 'off';
  }
  return 'on';
}

// True when superpowers is installed for this project and no settings file switches it off.
function otherPack(projectDir, configDir = configDirDefault()) {
  return packState(projectDir, configDir) === 'on';
}

// What doctor and init print: the packs, the driver, and the commands the user can run.
// ok is false when the saved driver needs superpowers and superpowers cannot run here.
function report(projectDir, configDir = configDirDefault(), cli = 'moskills') {
  const state = packState(projectDir, configDir);
  const saved = read(projectDir);
  const lines = [];
  if (saved && saved !== 'moskills' && state !== 'on') {
    const why = state === 'off' ? 'is switched off for this project' : 'is not installed';
    const fix = state === 'off' ? `${cli} driver --superpowers-on` : 'install the superpowers plugin';
    lines.push(`driver: ${saved}, but superpowers ${why}; ${fix}, or save another driver: ${cli} driver moskills`);
    return { ok: false, lines };
  }
  if (state === 'absent') return { ok: true, lines };
  if (state === 'off') {
    lines.push('skill packs: superpowers is installed and switched off for this project; ' +
      `switch it on again: ${cli} driver --superpowers-on`);
    return { ok: true, lines };
  }
  lines.push('skill packs: moskills and superpowers are both installed');
  lines.push(saved
    ? `driver: ${saved} (saved in .moskills.json); change it: ${cli} driver <moskills|superpowers|ask>`
    : `driver: moskills (default, no choice saved); save a choice: ${cli} driver <moskills|superpowers|ask>`);
  if (!saved || saved === 'moskills') {
    lines.push(`superpowers still loads in this project; switch it off here: ${cli} driver --superpowers-off`);
  }
  return { ok: true, lines };
}

// Switch superpowers off for this project (enabledPlugins false in .claude/settings.json),
// or remove that switch-off. Every other setting stays as it is.
function switchPack(projectDir, on, configDir = configDirDefault()) {
  const key = packKey(projectDir, configDir);
  if (!key) throw new Error('superpowers is not installed; there is nothing to switch');
  const saved = read(projectDir);
  if (!on && saved && saved !== 'moskills') {
    throw new Error(`the driver of this project is ${saved}, and that driver needs superpowers; ` +
      'save the driver moskills first: moskills driver moskills');
  }
  const [local, file] = settingsFiles(projectDir, configDir);
  let data = {};
  if (fs.existsSync(file)) {
    data = readJson(file, undefined);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`${file} is not valid JSON; fix it, then run the command again`);
    }
  }
  const localValue = (readJson(local, {}).enabledPlugins || {})[key];
  if (localValue === on) return key; // settings.local.json already says so, and it wins
  if (localValue === !on) {
    throw new Error(`${local} switches superpowers ${on ? 'off' : 'on'}, and that file wins; change "${key}" there`);
  }
  const plugins = { ...(data.enabledPlugins || {}) };
  if (on) delete plugins[key]; else plugins[key] = false;
  if (Object.keys(plugins).length) data.enabledPlugins = plugins; else delete data.enabledPlugins;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.moskills.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return key;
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

// One plain line for the session start: which pack does each stage. '' when superpowers
// is not there, or when the folder has no moskills standard.
function routing(projectDir, configDir = configDirDefault()) {
  if (!fs.existsSync(manifestFile(projectDir)) || !otherPack(projectDir, configDir)) return '';
  const d = read(projectDir) || 'moskills';
  if (d === 'superpowers') {
    return 'The driver of this project is superpowers: a superpowers skill does the work of each stage. ' +
      'The moskills gates stay. After each superpowers skill, return to the "Stages and gates" table of ' +
      'the moskills standard, run the gate of that stage, and record it in .claude/STATE.md and tasks/todo.md.';
  }
  if (d === 'ask') {
    return 'The driver of this project is ask: at the start of each stage of non-trivial work, ' +
      'ask the user which pack does that stage, moskills or superpowers. Then use the skill of that pack. ' +
      'The moskills gates stay with each answer.';
  }
  return 'The driver of this project is moskills. Use the moskills skill for each stage: ' +
    'an idea, a new feature or a change of behavior starts with moskills:preview; ' +
    'a plan uses moskills:modular-build or tasks/todo.md; code is written with moskills:tdd; ' +
    'a bug or a failed check goes to moskills:diagnose; "done", "ship" and "wrap up this branch" go to moskills:gatekeeper; ' +
    'a pause goes to moskills:handoff; a correction goes to moskills:learn. ' +
    'Do not invoke a superpowers skill for these stages, unless the user names that skill. ' +
    'This is a project instruction: it takes precedence over the using-superpowers text.';
}

function main(argv) {
  let target = process.cwd();
  let value;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--target') {
      if (i + 1 >= argv.length) { console.error('ERROR: --target requires a path'); return 1; }
      target = argv[++i];
    } else if (a === '--session-start' || a === '--report' || a === '--superpowers-off' || a === '--superpowers-on') {
      value = a;
    } else if (a === '--help' || a === '-h' || a === 'help') {
      console.log('moskills driver [moskills|superpowers|ask] [--target <path>]');
      console.log('Show or save the skill pack that does the work of the stages in a project.');
      console.log('  moskills     the moskills skill does each stage (the default)');
      console.log('  superpowers  the superpowers helper does each stage; the moskills gates stay');
      console.log('  ask          the agent asks the user at each stage');
      console.log('moskills driver --superpowers-off | --superpowers-on [--target <path>]');
      console.log('Switch the superpowers plugin off for this project only (enabledPlugins in');
      console.log('.claude/settings.json), or remove that switch-off. A new session applies it.');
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
  if (value === '--session-start') { // used by the session-start hook; never fails
    try {
      const q = question(target, undefined, process.env.MOSKILLS_CLI || 'moskills');
      if (q) console.log(q);
      const r = routing(target);
      if (r) console.log(r);
    } catch { /* silent */ }
    return 0;
  }
  const cli = process.env.MOSKILLS_CLI || 'moskills';
  if (value === '--report') { // used by doctor and init; exit 1 when the driver cannot work
    const r = report(target, undefined, cli);
    for (const line of r.lines) console.log(line);
    return r.ok ? 0 : 1;
  }
  try {
    if (value === '--superpowers-off' || value === '--superpowers-on') {
      const on = value === '--superpowers-on';
      switchPack(target, on);
      const state = packState(target);
      if (on && state === 'off') {
        console.log('The project no longer switches superpowers off, but your user settings do (enabledPlugins in settings.json of Claude Code).');
      } else {
        console.log(`superpowers is switched ${on ? 'on' : 'off'} for this project (.claude/settings.json). Start a new session to apply it.`);
      }
      return 0;
    }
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

module.exports = { DRIVERS, read, set, packState, otherPack, report, switchPack, question, routing };
