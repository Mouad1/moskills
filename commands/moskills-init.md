---
description: Install the moskills standard (managed layer + project seeds + version manifest) into the current project
allowed-tools: Bash
---

Install the moskills standard into the current project by running the CLI bundled with this plugin:

```bash
sh "${CLAUDE_PLUGIN_ROOT}/moskills" init --target .
```

In a Git repository, init installs two Git hooks by default:

- `pre-commit` refuses a commit that has a conflict marker, a blocked placeholder phrase, a secret, or stale run proof. It runs the guard of the moskills install, so it works in every worktree. In a checkout without `.moskills.json` it checks nothing.
- `post-checkout` gives a new worktree its managed files.

If the user does not want these hooks, add `--no-hooks`. The choice is saved as `"hooks": false` in `.moskills.json`:

```bash
sh "${CLAUDE_PLUGIN_ROOT}/moskills" init --target . --no-hooks
```

If the project is also used with Antigravity, Codex or another agent that reads `AGENTS.md` (or an `AGENTS.md` already exists), add `--agents` so those agents get `.agents/skills/` and a managed `AGENTS.md` block:

```bash
sh "${CLAUDE_PLUGIN_ROOT}/moskills" init --target . --agents
```

If the project uses OpenCode V2, add `--opencode` instead. It implies `--agents` and also writes native `.opencode/commands/`, an auto-discovered soft-gate plugin in `.opencode/plugins/moskills/`, and the `AGENTS.md` block:

```bash
sh "${CLAUDE_PLUGIN_ROOT}/moskills" init --target . --opencode
```

Then:

1. Show the user the command output (what was installed, what was kept).
2. Open the root `CLAUDE.md`. If it was just seeded, help the user fill the four REPLACE sections: purpose line, Stack, Project constraints (the 3-5 non-obvious rules agents must never break in this repo), and Commands. If a CLAUDE.md already existed, confirm the managed import block was appended and suggest slimming any content now covered by the standard (`.claude/standard/base.md`).
3. Verify the install:

```bash
sh "${CLAUDE_PLUGIN_ROOT}/moskills" doctor --target .
```

4. Suggest committing: `git add -A && git commit -m "chore: install moskills standard"`.

If the project keeps `.claude/` out of git, tell the user that each other checkout and worktree gets these files by itself. The post-checkout hook installs them at `git worktree add`. At session start, `moskills notice` runs `moskills sync --local`. Nobody runs init or sync in each checkout.

Never edit files under `.claude/standard/`, `.claude/commands/`, or `.claude/skills/` — they are managed and overwritten by `/moskills-sync`.
