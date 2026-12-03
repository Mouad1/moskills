# Agent hosts

moskills uses one project standard and one Git pre-commit gate. Each host gets
the smallest adapter that makes the standard discoverable and adds soft gates
inside that host.

| Host | Project entry point | Global skills | Soft gates |
|---|---|---|---|
| Claude Code | `.claude/` managed layer, `CLAUDE.md` imports, plugin hooks | Claude Code plugin | Session context, commit gate, visual flag |
| OpenCode V2 | `.opencode/commands/`, `.opencode/plugins/moskills/`, `.agents/skills/`, `AGENTS.md` | `~/.config/opencode/skills/` | Context and notice, commit gate, visual flag |
| Codex, Antigravity, other `.agents` readers | `.agents/skills/`, `AGENTS.md` | `~/.agents/skills/` or the host's skills folder | None; instructions ask for the CLI checks |
| Any terminal | Git pre-commit hook | n/a | Hard commit gate |

The Git pre-commit hook is the hard gate for every host. A host plugin can only
soften the experience while that host runs. If the host plugin cannot start the
moskills CLI, it fails open; the terminal commit still runs the hook.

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
- `--no-hooks` skips only the Git pre-commit wrapper.
- `--no-opencode-plugin` installs commands and skills but skips the OpenCode
  plugin. Only the Git hook then guards commits.
- `moskills link` adds `~/.config/opencode/skills/` when
  `~/.config/opencode` exists. `moskills unlink` removes only moskills links.

### Reload

OpenCode loads project commands and plugins at startup. Start a new OpenCode
session after `init` or `sync` if the commands or hooks do not appear.
