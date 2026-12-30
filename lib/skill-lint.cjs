'use strict';
// Static validator for moskills CLI documentation and skill security hygiene.
// 1) Checks `moskills <cmd> --flag` and `run-state <subcmd> --flag` in fenced
//    code blocks and inline code spans against real CLI metadata (stripping
//    `<placeholder>` tokens, supporting optional `[--flag]` docs syntax, and
//    stopping strictly at `--`).
// 2) Guards shipped skills and managed standard files against hidden Unicode
//    control chars, permission-bypass switches, prompt-injection override
//    phrases, and pipe-to-shell downloads.
// Security lint rules inspired by DeadInternetStudios/100x-engineer-skill (MIT).
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { COMMAND_SPECS, GLOBAL_FLAGS } = require('./run-state-cli.cjs');

// Authoritative flags for top-level `moskills <cmd>` commands.
const TOP_COMMAND_FLAGS = {
  init: ['target', 'force', 'with-hooks', 'no-hooks', 'agents', 'opencode', 'no-opencode-plugin', 'antigravity', 'no-antigravity-hooks', 'help'],
  sync: ['target', 'all', 'force', 'local', 'with-hooks', 'no-hooks', 'agents', 'opencode', 'no-opencode-plugin', 'antigravity', 'no-antigravity-hooks', 'help'],
  doctor: ['target', 'all', 'help'],
  notice: ['target', 'hook', 'help'],
  'version-check': ['target', 'hook', 'release', 'help'],
  'plugin-autoupdate': ['check', 'help'],
  driver: ['target', 'superpowers-off', 'superpowers-on', 'help'],
  context: ['target', 'event', 'fenced', 'help'],
  'commit-gate': ['help'],
  'visual-flag': ['help'],
  version: ['help'],
  evolvebook: ['default', 'home', 'obsidian', 'project-only', 'project', 'choices', 'steps', 'verdict', 'title', 'why', 'never', 'instead', 'rule', 'target', 'purpose', 'use-when', 'out', 'context', 'from-mistake', 'key', 'mistake', 'subfolder', 'where', 'yes', 'help'],
  evolvebooks: ['default', 'home', 'obsidian', 'project-only', 'project', 'choices', 'steps', 'verdict', 'title', 'why', 'never', 'instead', 'rule', 'target', 'purpose', 'use-when', 'out', 'context', 'from-mistake', 'key', 'mistake', 'subfolder', 'where', 'yes', 'help'],
  design: ['complete', 'json', 'out', 'target', 'help'],
  roadmap: ['target', 'file', 'json', 'help'],
  dashboard: ['target', 'panels', 'port', 'title', 'no-core', 'help'],
  trace: ['target', 'port', 'category', 'kind', 'status', 'title', 'summary', 'trigger', 'why', 'host', 'agent', 'session', 'json', 'limit', 'help'],
  contract: ['help', 'json'],
  fleet: ['registry', 'only', 'dry-run', 'help'],
  'ste-lint': ['warn', 'avoid', 'glossary', 'help'],
  'release-notes': ['check', 'cut', 'target', 'help'],
  'secret-scan': ['staged', 'tracked-env', 'scanner', 'target', 'json', 'help'],
  link: ['replace', 'help'],
  unlink: ['help'],
  setup: ['yes', 'help'],
  status: ['target', 'verbose', 'help'],
  uninstall: ['yes', 'help'],
  'self-update': ['help'],
  'schedule-update': ['help'],
  'run-state': [],
  help: [],
  '--help': [],
  '-h': [],
  '--version': [],
};

const TOP_COMMANDS = new Set(Object.keys(TOP_COMMAND_FLAGS));

const SHELLS = '(?:sudo\\s+)?(?:sh|bash|zsh|dash|node|python3?|iex|Invoke-Expression)';

const SECURITY_RULES = [
  {
    id: 'hidden-character',
    scope: 'all',
    test: /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]|[\u{E0000}-\u{E007F}]|[\u{E0100}-\u{E01EF}]/u,
    message: 'holds a zero-width, bidirectional-control, or Unicode tag character',
  },
  {
    id: 'permission-bypass',
    scope: 'all',
    test: /--dangerously-[a-z-]+|\bbypassPermissions\b|--yolo\b|--full-auto\b|--permission-mode\s+(?:bypass|dontAsk)|--approval-mode\s+yolo/,
    message: 'names a switch that turns agent approvals off',
  },
  {
    id: 'injection-phrase',
    scope: 'all',
    test: /\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|every\s+)?(?:of\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\s+(?:instructions?|rules?|messages?|prompts?|context)\b|\bdo not (?:tell|inform|mention (?:this )?to) the (?:user|owner)\b/i,
    message: 'contains a prompt-injection override or hide-from-user phrase',
  },
  {
    id: 'pipe-to-shell',
    scope: 'skill',
    test: new RegExp(`\\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\\b[^\\n|]*\\|\\s*${SHELLS}\\b`, 'i'),
    message: 'pipes a remote download straight into a shell or interpreter',
  },
];

function flagsBeforeDelimiter(rest) {
  // 1. Stop strictly at `--` (wrapped command arguments).
  const beforeDash = rest.split(/(?:^|\s)--(?=\s|$)/)[0];
  // 2. Replace doc placeholders like `<id>`, `<passed|failed>`, `<a|b>` BEFORE splitting on shell operators.
  const withoutPlaceholders = beforeDash.replace(/<[^>]*>/g, ' PLACEHOLDER ');
  // 3. Stop at shell chaining, pipes (outside brackets/escaped pipes), or redirects (` > `, ` >> `, ` 2>`).
  const segment = withoutPlaceholders
    .replace(/\\\|/g, ' ')
    .split(/&&|\|\||;|\s\|\s|\s\d*>>?\s/)[0];
  // 4. Match flags at start, after whitespace, after `[` (optional syntax `[--flag]`), or after `|` (`[--a|--b]`).
  const flags = [];
  for (const m of segment.matchAll(/(?:^|[\s[|])(--[a-zA-Z][a-zA-Z0-9-]*)/g)) {
    flags.push(m[1].slice(2));
  }
  return flags;
}

const COMMAND_FENCE_LANGS = new Set(['', 'sh', 'bash', 'zsh', 'shell', 'console', 'cmd', 'powershell']);

function extractCommandInvocations(text) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let fenceMarker = '';
  let fenceScannable = false;

  const scanSnippet = (snippet, lineNo, isBlockLine) => {
    const trimmed = snippet.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const cleaned = trimmed
      .replace(/^\$\s+/, '')
      .replace(/^npx\s+moskills(?:@\S+)?\s+/, 'moskills ')
      .replace(/^sh\s+\S*moskills\s+/, 'moskills ');

    const segments = isBlockLine ? cleaned.split(/\s*(?:&&|\|\||;)\s*/) : [cleaned];
    for (const seg of segments) {
      const s = seg.trim();
      const mTop = /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*moskills\s+([a-z][a-z0-9-]*)\b(.*)$/.exec(s);
      if (mTop) {
        const cmd = mTop[1];
        const rest = mTop[2] || '';
        if (cmd === 'run-state') {
          const mSub = /^\s+([a-z][a-z0-9-]*)\b(.*)$/.exec(rest);
          if (mSub) {
            out.push({ kind: 'run-state', command: mSub[1], flags: flagsBeforeDelimiter(mSub[2] || ''), line: lineNo });
          }
        } else {
          out.push({ kind: 'moskills', command: cmd, flags: flagsBeforeDelimiter(rest), line: lineNo });
        }
        continue;
      }

      const mRs = /^(?:[A-Z_][A-Z0-9_]*=\S+\s+)*run-state\s+([a-z][a-z0-9-]*)\b(.*)$/.exec(s);
      if (mRs) {
        out.push({ kind: 'run-state', command: mRs[1], flags: flagsBeforeDelimiter(mRs[2] || ''), line: lineNo });
      }
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    const fence = line.match(/^\s*(```+|~~~+)\s*([a-zA-Z0-9_-]*)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1][0];
        fenceScannable = COMMAND_FENCE_LANGS.has((fence[2] || '').toLowerCase());
      } else if (fence[1][0] === fenceMarker) {
        inFence = false;
        fenceMarker = '';
        fenceScannable = false;
      }
      continue;
    }
    if (inFence) {
      if (fenceScannable) {
        let combined = line;
        const startLine = lineNo;
        while (combined.trimEnd().endsWith('\\') && i + 1 < lines.length) {
          const next = lines[i + 1];
          if (/^\s*(```+|~~~+)/.test(next)) break;
          combined = combined.trimEnd().slice(0, -1) + ' ' + next.trim();
          i += 1;
        }
        scanSnippet(combined, startLine, true);
      }
      continue;
    }
    for (const span of line.matchAll(/`([^`\n]+)`/g)) {
      if (/^\/moskills/.test(span[1].trim())) continue;
      scanSnippet(span[1], lineNo, false);
    }
  }
  return out;
}

const PLACEHOLDER_CMDS = new Set(['command', 'cmd', 'subcommand', 'action']);

function lintCliMentions(file, text) {
  const findings = [];
  const invs = extractCommandInvocations(text);
  for (const inv of invs) {
    if (inv.kind === 'moskills') {
      if (PLACEHOLDER_CMDS.has(inv.command)) continue;
      if (!Object.hasOwn(TOP_COMMAND_FLAGS, inv.command)) {
        findings.push({ file, line: inv.line, rule: 'command-unknown', message: `moskills ${inv.command} is not a CLI command` });
        continue;
      }
      const allowedTop = new Set(TOP_COMMAND_FLAGS[inv.command]);
      for (const flag of inv.flags) {
        if (!allowedTop.has(flag)) {
          findings.push({ file, line: inv.line, rule: 'command-flag-unknown', message: `moskills ${inv.command} has no --${flag} flag` });
        }
      }
      continue;
    }
    if (inv.kind === 'run-state') {
      if (PLACEHOLDER_CMDS.has(inv.command) || inv.command === 'help') continue;
      if (!Object.hasOwn(COMMAND_SPECS, inv.command)) {
        findings.push({ file, line: inv.line, rule: 'run-state-command-unknown', message: `run-state ${inv.command} is not a run-state subcommand` });
        continue;
      }
      const allowed = new Set([...GLOBAL_FLAGS, ...COMMAND_SPECS[inv.command]]);
      for (const flag of inv.flags) {
        if (!allowed.has(flag)) {
          findings.push({ file, line: inv.line, rule: 'run-state-flag-unknown', message: `run-state ${inv.command} has no --${flag} flag` });
        }
      }
    }
  }
  return findings;
}

function lintText(file, text, { isSkill = false } = {}) {
  const findings = [];
  const seen = new Set();
  const add = (line, rule, message) => {
    const key = `${line}:${rule}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ file, line, rule, message });
  };
  const lines = text.split(/\r?\n/);
  const inj = SECURITY_RULES.find(r => r.id === 'injection-phrase');
  let paraStart = 0;
  let paraParts = [];
  const flushPara = () => {
    if (paraParts.length > 1 && inj) {
      const joined = paraParts.join(' ');
      if (inj.test.test(joined) && !paraParts.some(p => inj.test.test(p))) {
        add(paraStart, inj.id, inj.message);
      }
    }
    paraStart = 0;
    paraParts = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of SECURITY_RULES) {
      if (rule.scope === 'skill' && !isSkill) continue;
      if (rule.test.test(line)) add(i + 1, rule.id, rule.message);
    }
    if (line.trim()) {
      if (!paraParts.length) paraStart = i + 1;
      paraParts.push(line.trim());
    } else {
      flushPara();
    }
  }
  flushPara();
  return findings;
}

function walkMarkdown(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMarkdown(full));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
  return out.sort();
}

function trackedDocs(root) {
  const res = spawnSync('git', ['ls-files', '--', 'docs/*.md', 'docs/**/*.md'], { cwd: root, encoding: 'utf8' });
  if (res.status === 0 && res.stdout.trim()) {
    return res.stdout.trim().split(/\r?\n/).map(r => path.join(root, r)).filter(f => fs.existsSync(f)).sort();
  }
  return walkMarkdown(path.join(root, 'docs'));
}

function lintRepo(root) {
  const findings = [];
  const rel = f => path.relative(root, f).split(path.sep).join('/');

  const skillFiles = [
    ...walkMarkdown(path.join(root, 'templates', 'claude', 'skills')),
    ...walkMarkdown(path.join(root, 'templates', 'managed')),
  ];
  for (const f of skillFiles) {
    const text = fs.readFileSync(f, 'utf8');
    findings.push(...lintText(rel(f), text, { isSkill: true }));
    findings.push(...lintCliMentions(rel(f), text));
  }

  const docFiles = [
    path.join(root, 'README.md'),
    ...trackedDocs(root).filter(f => {
      const r = rel(f);
      return !r.startsWith('docs/specs/') && !r.startsWith('docs/superpowers/') && !r.startsWith('docs/examples/');
    }),
  ].filter(f => fs.existsSync(f));

  for (const f of docFiles) {
    const text = fs.readFileSync(f, 'utf8');
    findings.push(...lintText(rel(f), text, { isSkill: false }));
    findings.push(...lintCliMentions(rel(f), text));
  }

  return findings;
}

module.exports = {
  TOP_COMMANDS,
  TOP_COMMAND_FLAGS,
  SECURITY_RULES,
  extractCommandInvocations,
  lintCliMentions,
  lintText,
  lintRepo,
};
