# Automatic local sync, and Git hooks that are safe with several worktrees

Status: approved by the owner on 2026-12-16, with yes to the two questions. Size: project. Branch: `t3/managed-moskills-autosync`, based on `main` (0.12.1).

## Problem

The owner's request, 2026-12-15: "I need the moskills auto sync to be managed on the moskills level". It came from an install of moskills 0.12.1 in a project that keeps `.claude/` and `.agents/` out of git and has 9 worktrees.

1. The managed files exist only in the checkout where `init` or `sync` ran. A new worktree has `.moskills.json` and the imports in `CLAUDE.md`, but none of the files that the imports name. `moskills doctor` lists each file as missing.
2. The Git pre-commit hook is one file for all the worktrees of a clone. It runs `.claude/hooks/agent-guard.sh` of the current checkout. In a worktree without that file, it prints `pre-commit: missing .claude/hooks/agent-guard.sh` and refuses the commit. Reproduced on 2026-12-16 in a new repository with one linked worktree.
3. For that reason the install used `--no-hooks`. Then the proof check is soft and the secret scan is missing.
4. After a plugin update, each checkout is outdated until a person runs `/moskills-sync` there.
5. The text of `/moskills-init` says that the hook needs `--with-hooks`. The CLI installs the hook by default.

## Goal

A project with `.moskills.json` has a current managed layer in each checkout. No person runs `init` or `sync` in each checkout. A commit in a worktree is not refused because that worktree has no managed files.

## Words

| Word | Meaning |
| --- | --- |
| checkout | The main working tree of a clone, or one linked worktree. |
| managed layer | The files that moskills owns: `.claude/standard/`, `.claude/commands/`, `.claude/skills/`, `.claude/hooks/agent-guard.sh`, and the `.agents/` and `.opencode/` files that the manifest turns on. |
| local layer | A managed layer that the project keeps out of git. The test: git ignores `.claude/standard/.manifest.sum`. |
| project record | The files of the standard that git tracks: `.moskills.json`, and the managed blocks in `CLAUDE.md` and `AGENTS.md`. |
| install | The folder of the moskills CLI on this machine: the Claude Code plugin, the npm package, or a git clone. |

## Chosen approach

One rule gives the safety: **automatic steps write only paths that git ignores, and files in the `.git` folder.** A tracked file changes only when a person runs `moskills sync`.

```mermaid
flowchart TD
  A[git worktree add, by any tool] --> PC[post-checkout hook]
  B[Session start: Claude Code plugin, OpenCode plugin, Antigravity hook, or the AGENTS.md line] --> N[moskills notice]
  PC --> L[moskills sync --local]
  N --> L
  L --> Q{.moskills.json here, and the layer is local?}
  Q -->|no| Z[no change]
  Q -->|yes| W[write missing and older files, only on ignored paths]
  W --> M[one line: what changed]
  C[git commit in any worktree] --> H[pre-commit hook]
  H -->|no .moskills.json| P[pass, no checks]
  H -->|install found| G[guard of the install: phrases, secrets, proof]
  H -->|install not found| X[warn and pass; refuse only when runs exist here]
```

The diagram shows the two triggers of the local sync, and what the pre-commit hook does in each checkout.

Two other approaches are not chosen:

- **The plugin serves the files, with no copy in the checkout.** The imports in `CLAUDE.md` need a path inside the project. The npm install and the other agents have no plugin.
- **The automatic step also updates tracked files.** Each of 9 worktrees then has uncommitted changes to the same files after a plugin update, and each branch commits them.

## Design

### 1. `moskills sync --local`

A new mode of `sync`. It brings the local layer of one checkout to the version of the install. It never fails: the exit code is 0. It prints nothing when it changes nothing, with the two exceptions in the table.

It acts only when all of these are true:

- the target has `.moskills.json`;
- the target is inside a git working tree;
- git ignores `.claude/standard/.manifest.sum`.

It records the version of the layer in `.claude/standard/.version` (one line). When that file is missing, the version in `.moskills.json` counts. The plain `moskills sync` and `moskills init` write the same file.

The first row that matches wins:

| State of the checkout | Action |
| --- | --- |
| The major version differs | No change. One line says to run `moskills sync`. Migrations run only in the plain sync. |
| Layer version is newer than the install | No change. One line says that the install is older. |
| No managed files | Install all of them. |
| Layer version is the install version or older | Write each file that is missing. Replace each file that differs from the install and has the checksum that moskills recorded. |
| A managed file was edited by hand (checksum differs from the record, or no record) | Keep it. Count it in the output line. A file with no record that is byte-identical to the install is not edited: record it. |
| The install no longer ships a file of the record | Remove it when its checksum is the recorded one and neither `CLAUDE.md` nor `AGENTS.md` names it. |

Inside `notice`, the lines of the first two rows are left out when the usual line of `notice` says the same.

It writes each file to a temporary name, then renames it. A stopped install leaves no half file.

For each path it writes, it first asks git whether the path is ignored. It skips a path that is not ignored, and does not count it as edited.

It also does these steps:

- It creates `.claude/STATE.md`, `tasks/todo.md` and `tasks/lessons.md` from the templates, each only when the file is missing and git ignores its path. `moskills doctor` needs these three files.
- It writes the path of the install to `moskills-root` in the common `.git` folder of the clone (section 3).
- It installs or replaces the moskills Git hooks (section 4).

It never does these steps:

- change `.moskills.json`, `.gitignore`, `CLAUDE.md`, `AGENTS.md` or `.claude/settings.json`;
- create `.claude/settings.local.json`, because that file allows commands without a question;
- run code from the project. It reads `.moskills.json` as text.

Output, on one line, only when a file changed:

- `moskills: installed the managed layer v0.13.0 in this checkout (57 files).`
- `moskills: updated the managed layer of this checkout from v0.12.1 to v0.13.0 (12 files).`
- With edited files, it adds: `Kept 2 edited files: run moskills doctor.`

### 2. Two triggers

**Session start.** `moskills notice` runs the local sync first, then prints its usual lines. These hosts call `notice` today, so their installed files need no change:

| Agent | What calls `notice` |
| --- | --- |
| Claude Code | the `SessionStart` hook of the plugin |
| OpenCode | the moskills plugin in `.opencode/plugins/` |
| Antigravity | the hook in `.agents/hooks.json` |
| Codex and others | the agent, from the line in the managed block of `AGENTS.md` |

In Claude Code, the local sync can install the layer after `CLAUDE.md` is loaded. In that session, the hook text also tells the agent to read the files in `.claude/standard/`.

**Worktree creation.** A new Git `post-checkout` hook runs `moskills sync --local` when the checkout has `.moskills.json` and no `.claude/standard/.manifest.sum`. Git runs this hook at the end of `git worktree add`, so the files exist before a session starts, for each agent and each tool. In all other cases the hook does nothing. Its exit code is always 0.

`MOSKILLS_NO_AUTOSYNC=1` turns both triggers off. `moskills sync --local` typed by a person still runs.

After a plugin update, the next session start in each checkout updates its local layer. The project record stays at its version until a person runs `moskills sync` in one checkout and commits. `notice` and `doctor` say so in one line, as they do today.

### 3. The install path, one per clone

Today `init` writes the install path to `.claude/hooks/moskills-root` in the checkout. A new worktree does not have it.

`init`, `sync` and `sync --local` also write it to `<common git folder>/moskills-root`. `git rev-parse --git-common-dir` gives that folder; all worktrees of a clone share it. The file in the checkout stays, for the host plugins and for older hooks.

The hooks find the install in this order: `MOSKILLS_ROOT`, the file in the common git folder, then `moskills` on `PATH`. They do not read the file in the checkout: a project could track that file and name a folder of its own.

### 4. Git hooks

**pre-commit** (replaces the template):

| Checkout | Result |
| --- | --- |
| No `.moskills.json` | Exit 0, no checks, no output. The branch does not use the standard. |
| `.moskills.json`, install found | Run `templates/claude/hooks/agent-guard.sh` of the install, with `MOSKILLS_ROOT` set. It checks conflict markers, blocked phrases, secrets and run proof. |
| `.moskills.json`, install not found, no `.moskills/runs/` | Print one warning with the fix, exit 0. |
| `.moskills.json`, install not found, `.moskills/runs/` exists | Refuse, as today: a run exists and the proof cannot be checked. |

The hook runs the guard of the install, not the copy in the checkout. So it works in a worktree without managed files, and it runs no file from the project.

**post-checkout**: section 2.

**Ownership.** Each moskills hook has the line `# moskills:hook` near the top. moskills replaces a hook that has this line, or that is byte-identical to the pre-commit template of 0.12.1 and older. It never changes another hook. It writes a hook only when the hooks folder is inside the common git folder, so a tracked hooks folder (`core.hooksPath`) stays as it is.

**When hooks are installed.** `init --no-hooks` records `"hooks": false` in `.moskills.json`, and `sync` keeps that line. `init --with-hooks` removes it. With that line, no step installs a hook; an old moskills hook is still replaced. Without it, `init`, `sync` and `sync --local` install the two hooks in a clone that has none. The owner approved this (question 1).

**Two other choices of `init` are recorded the same way.** `--no-opencode-plugin` records `"opencode_plugin": false`, and `--no-antigravity-hooks` records `"antigravity_hooks": false`. Today the manifest does not hold them, so a local sync would install what the user left out.

**Two installs.** An install that is older than the install named in `moskills-root` changes neither that file nor the hooks.

### 5. `moskills doctor`

- **Locks.** `lock commit-proof` and `lock secret-scan` are `hard` when the pre-commit hook is byte-identical to the template of the install, the install is found and Node.js is present. A hook of another tool that calls `agent-guard.sh` counts as today. A pre-commit hook from 0.12.1 or older is a finding: `old pre-commit hook: it refuses commits in a worktree without managed files; run moskills sync`. This finding makes doctor exit 1.
- **Local sync.** One line: `local sync: on (session start and git post-checkout)`, `on (session start only; no moskills post-checkout hook)`, `off (MOSKILLS_NO_AUTOSYNC=1)`, or `not used (the managed layer is tracked in git)`.
- **Worktrees.** When the clone has more than one checkout, doctor prints one line with counts, then one line for each checkout that is not current:

```text
myapp   worktrees: 9 checkouts: 5 current, 2 without managed files, 1 older, 1 without .moskills.json
myapp   worktree /path/a: no managed files (installed at the next session start)
myapp   worktree /path/b: no .moskills.json (branch feat/x)
myapp   worktree /path/c: managed layer v0.12.0 (updated at the next session start)
```

  A checkout is current when it has `.moskills.json`, `.claude/standard/.manifest.sum`, and a layer version equal to the install version. The counts include the target; a count of zero is left out. These lines are information. The exit code of doctor comes from the target checkout only, as today.

### 6. Text

- `commands/moskills-init.md`: the hook is installed by default; `--no-hooks` skips it. The same correction in `docs/examples/node-project.md`, `docs/examples/python-project.md` and `migrations/README.md`.
- The npm launcher `bin/moskills.cjs` passes `sync --local` through with no added option and no changed output. Its help line and `docs/testing-from-a-to-z.md` get the same hook correction.
- `moskills --help`, `docs/install.md`, `docs/hosts.md`, `docs/command-reference.md`, `docs/lifecycle.md`: the local sync, the two hooks, `MOSKILLS_NO_AUTOSYNC`.
- `CHANGELOG.md` under `## Unreleased`.

## Error handling

- `sync --local` and the post-checkout hook never stop a session start, a checkout or a `git worktree add`. An error gives exit code 0 and at most one line on stderr.
- A missing `git`, a target outside a git working tree, or a tracked layer: no change, no output.
- Two session starts in one checkout at the same time: each writes the same bytes. The checksum file is written to a temporary name and renamed.
- Two installs of different versions on one machine: the newer one wins. An older install never replaces a newer layer.

## Testing

Test first, in a new file `tests/worktree-local-sync.test.cjs`, added to `npm test`. The fixture is a new git repository whose `.gitignore` has `.claude/` and `.agents/`, with `moskills init`, one commit, and two linked worktrees.

- A worktree made with `git worktree add` has the managed files, and `moskills doctor` exits 0 there (post-checkout trigger).
- With `MOSKILLS_NO_AUTOSYNC=1` at creation, the worktree has no managed files; then `moskills notice` installs them and prints one line (session-start trigger).
- A commit in a worktree without managed files lands. A commit there that adds a secret is refused.
- A commit in a worktree without `.moskills.json` lands with no output.
- `notice` updates a local layer of an older version.
- `notice` keeps an edited file and counts it.
- `notice` does not change a layer of a newer version.
- `git status --porcelain` is the same before and after each automatic step.
- A clone with the pre-commit hook of 0.12.1 gets the new hook from `sync`; a hook that moskills did not write stays byte-identical.
- `init --no-hooks` records `"hooks": false`; no later step installs a hook.
- `doctor` prints the `worktrees:` lines with the right counts, and its exit code does not depend on the other checkouts.
- With `MOSKILLS_NO_AUTOSYNC=1`, `notice` changes no file.
- A hooks folder set by `core.hooksPath` inside the working tree gets no file.
- With no install found, a commit lands with one warning; with a run in the checkout, it is refused.
- A layer of another major version gets no file change.
- A project that tracks `.claude/` gets no file change from `notice`.

A test makes an older or a newer install by a copy of the repository with another `VERSION`.

The full suite runs on the instabox VM `moskills-test`.

## Non-goals

- No change to a tracked file without a person. No automatic commit.
- No command that syncs all worktrees of a clone in one call. Each checkout is updated at its next session start.
- No switch for one project that turns the local sync off. The environment variable is the switch.
- No removal of `.claude/hooks/agent-guard.sh` from the managed layer; other hook wrappers call it.
- No release, version bump or npm publish in this branch.
- No change in any project other than moskills.

## Rules

Rules MSK-029 to MSK-044 in `docs/rules.md`, one behaviour for each rule.

## Questions answered by the owner

1. May the automatic local sync install the two Git hooks in a clone that has none? Answer: yes, unless `.moskills.json` has `"hooks": false`. The new pre-commit hook passes in a checkout without `.moskills.json` and runs no file from the project. An install with `--no-hooks` on 0.12.1 did not write that line. Such a project gets the hooks at its next session start. The other choice: only a person installs hooks, with `init` or `sync`. The local sync then only replaces an old moskills hook.
2. Is it right that the project record changes only by a plain `moskills sync` and a commit? Answer: yes. After a plugin update, the local files of each checkout update at session start. `doctor` shows `OUTDATED` for the manifest until one sync and one commit reach the branch of the checkout. Until then `CLAUDE.md` imports the old list of standard files: a new standard file is on disk but not imported.

## Calls made by the author

- `notice` runs the local sync, so the hosts that call `notice` today need no new file. The help text of `notice` says so.
- The pre-commit hook runs the guard of the install, never the copy in the checkout.
- In a checkout without `.moskills.json`, the pre-commit hook does no check, not even the secret scan: that branch does not use the standard.
- The local sync does not create `.claude/settings.local.json`.
- The post-checkout hook acts only when the checkout has no managed files. An older layer waits for the session start. A branch switch stays fast.
- The doctor lines for other worktrees do not change the exit code.
