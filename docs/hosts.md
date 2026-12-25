# Agent hosts

moskills uses one project standard and one Git pre-commit gate. Each host gets
the smallest adapter that makes the standard discoverable and adds soft gates
inside that host.

| Host | Project entry point | Global skills | Soft gates |
|---|---|---|---|
| Claude Code | `.claude/` managed layer, `CLAUDE.md` imports, plugin hooks | Claude Code plugin | Session context, commit gate, visual flag |
| OpenCode V2 | `.opencode/commands/`, `.opencode/plugins/moskills/`, `.agents/skills/`, `AGENTS.md` | `~/.config/opencode/skills/` | Context and notice, commit gate, visual flag |
| Antigravity | `.agents/rules/moskills-*.md`, `.agents/hooks.json`, `.agents/skills/`, `AGENTS.md` | `~/.gemini/config/skills/` (and T3 Antigravity userdata) | SessionStart / PreInvocation context, PreToolUse commit gate, PostToolUse visual flag |
| Codex, other `.agents` readers | `.agents/skills/`, `AGENTS.md` | `~/.agents/skills/` or the host's skills folder | None; instructions ask for the CLI checks |
| Any terminal | Git pre-commit hook | n/a | Hard commit gate |

The Git pre-commit hook is the hard gate for every host. A host plugin can only
soften the experience while that host runs. If the host plugin cannot start the
moskills CLI, it fails open; the terminal commit still runs the hook.

## Claude Code review check

The plugin registers skills directly. A shortcut with the same name can hide the skill instructions.
The plugin keeps the separate init, sync and doctor commands.

To check the next standalone review reply, start Claude Code with the plugin installed and the following environment variable.

```sh
MOSKILLS_SKILL_CONTRACTS=1 claude
```

The `diff-review` skill registers a [one-time Stop hook](https://code.claude.com/docs/en/hooks#hooks-in-skills-and-agents).
It reads only the final message from the hook event. If fields are missing, it requests one correction.
The hook skips a continuation, never stores the message and stays off by default. It requires the Claude plugin root.
For composite tasks or a custom output format, leave it off and check the standalone report separately.
All hosts can use [the contract CLI](command-reference.md#skill-output-contracts).

## OpenCode V2

Install the CLI once, then opt the project in:

```sh
npm install -g moskills
cd your-project
moskills init --opencode
```

`--opencode` implies `--agents` and records `"opencode": true` in
`.moskills.json`. Later `moskills sync` runs keep the native assets without the
flag. Use `moskills sync --opencode` for an existing project.

What OpenCode discovers:

| Path | Purpose |
|---|---|
| `.opencode/commands/*.md` | Slash commands with `description` frontmatter and `$ARGUMENTS` |
| `.agents/skills/` | Project skills, the same copies Codex and other `.agents` readers use |
| `AGENTS.md` | Managed instruction block written by `--agents` |
| `.opencode/plugins/moskills/index.js` | Auto-discovered local plugin |

The plugin does not reimplement moskills. It runs the installed CLI:

- `moskills context` and `moskills notice` once per OpenCode session, pushed as
  system text. Prompt text is never rewritten.
- `moskills commit-gate` for a `shell` action that runs `git commit`. OpenCode
  denies the action only when the CLI returns deny JSON. A missing CLI or bad
  output does not deny.
- `moskills visual-flag` after a successful `edit`, `write`, `patch`, or
  `apply_patch` tool call.

The skip flags match the CLI: `MOSKILLS_NO_CONTEXT=1`,
`MOSKILLS_NO_COMMIT_GATE=1`, and `MOSKILLS_NO_VISUAL_GATE=1`.

### Boundaries

- moskills never edits `opencode.json(c)`.
- moskills does not copy skills into `.opencode/skills/`; OpenCode already reads
  `.agents/skills/`.
- `--no-hooks` skips only the two Git hooks (pre-commit and post-checkout).
- `--no-opencode-plugin` installs commands and skills but skips the OpenCode
  plugin. Only the Git hook then guards commits. The choice is saved as
  `"opencode_plugin": false` in `.moskills.json`; `sync --opencode` removes it.
- A project can keep `.opencode/` and `.agents/` out of git. Then a new worktree
  gets these files from the Git post-checkout hook. Each session start updates
  them: `moskills notice` runs `moskills sync --local`. See "Several checkouts
  and worktrees" in `docs/install.md`.
- `moskills link` adds `~/.config/opencode/skills/` when
  `~/.config/opencode` exists. `moskills unlink` removes only moskills links.

### Reload

OpenCode loads project commands and plugins at startup. Start a new OpenCode
session after `init` or `sync` if the commands or hooks do not appear.

## Antigravity

Install the CLI once, then opt the project in:

```sh
moskills init --antigravity
```

`--antigravity` implies `--agents` and records `"antigravity": true` in
`.moskills.json`. Later `moskills sync` runs keep the Antigravity rules and
hooks without the flag. Use `moskills sync --antigravity` for an existing
project.

What Antigravity discovers automatically:

| Path | Purpose |
|---|---|
| `.agents/rules/moskills-*.md` | Managed standard rules loaded automatically (under the 24 KB per-file cap) |
| `.agents/skills/` | Project skills with `SKILL.md` frontmatter (progressive disclosure) |
| `AGENTS.md` | Managed instruction block written by `--agents` |
| `.agents/hooks.json` | Lifecycle hooks (`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse`) |
| `.agents/hooks/moskills-hook.cjs` | Zero-dependency hook adapter delegating to the installed `moskills` CLI |

The hook adapter follows Antigravity's `hooks.json` contract:

- `SessionStart` and `PreInvocation` run `moskills context` (plus `moskills notice`
  at session start) and emit `injectSteps` with `systemMessage`.
- `PreToolUse` on `run_command` runs `moskills commit-gate` for `git commit`
  commands and returns `{"decision": "deny", "reason": "..."}` with exit code `0`
  (or fails open with `{"decision": "allow"}` if the CLI is absent).
- `PostToolUse` on file edit/write tools runs `moskills visual-flag` so UI edits
  require visual proof before `run-state done`.

Skip flags match the CLI: `MOSKILLS_NO_CONTEXT=1`, `MOSKILLS_NO_COMMIT_GATE=1`,
and `MOSKILLS_NO_VISUAL_GATE=1`. Use `--no-antigravity-hooks` to install skills
and rules without `.agents/hooks.json`.

For global skills, `moskills link` links into `~/.gemini/config/skills` and any
separate T3 Code Antigravity userdata `~/.t3/userdata/providers/antigravity/*/config/skills`.
