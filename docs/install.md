# Installing and updating moskills

The full install guide. The short version is in the [README](../README.md).

## Install

moskills installs a versioned **standard** into each project: managed files
owned by the tool (`.claude/standard/`, commands, skills, guard hook) that
upgrades rewrite, plus project seeds you own (`CLAUDE.md`, `.claude/STATE.md`,
`tasks/`) that are created once and never touched again.

Pick your route. None of them needs a manual clone.

| You use | Install |
|---|---|
| Claude Code | the plugin, below |
| OpenCode V2 | the CLI opt-in, see [OpenCode V2](#opencode-v2) |
| Antigravity, Codex, other agents | one terminal line, see [Other agents](#other-agents-antigravity-codex-) |
| More than one | install each; they share the project standard and do not conflict |

### Claude Code

The `moskills` CLI ships inside the plugin and is driven by its meta-commands.
From inside Claude Code, add the marketplace once, then install:

```text
/plugin marketplace add Mouad1/moskills
/plugin install moskills@moskills
```

This makes all skills and slash commands available globally. Then, inside each
project that should carry the standard:

```text
/moskills-init
```

This installs the managed layer (`.claude/standard/`, commands, skills, guard
hook), seeds project files once (`CLAUDE.md`, `.claude/STATE.md`, `tasks/`,
`docs/prd.md`, `docs/rules.md`),
adds `.claude/settings.local.json` and `.moskills/runs/` to `.gitignore`, and records the installed
version in `.moskills.json`.

`.claude/STATE.md` is not on that ignore list, and the commit gate does not skip or refuse it. The file is the project's notes (goal, checkpoints, findings), so ignoring it would drop them from the repo and refusing it would block an ordinary checkpoint commit. The generated Run proof block inside the file is rewritten only when its text changes, and that text has no clock, so a prompt that does not change proof leaves the file untouched.

In a Git repository, init installs two Git hooks. They are on by default.
The pre-commit hook runs for every agent and for a `git commit` typed in a
terminal. The post-checkout hook gives a new worktree its managed files (see
"Several checkouts and worktrees" below). Pass `--no-hooks` to install none.
The choice is saved as `"hooks": false` in `.moskills.json`, so `sync` and the
local sync keep it; `init --with-hooks` removes it:

```text
sh "${CLAUDE_PLUGIN_ROOT}/moskills" init --target . --no-hooks
```

moskills never changes a hook that another tool wrote, and it writes no hook
when `core.hooksPath` names a folder outside `.git`.

The hook blocks conflict markers and risky placeholder phrases in staged
files. It also enforces the run-proof gate: when a run exists, a commit is
refused while a staged file in that run's scope has missing, failed, or stale
proof. `MOSKILLS_NO_COMMIT_GATE=1` turns the proof check off; a commit it lets
through without current proof is still recorded in the run, and an accepted
result goes back to pending. Claude Code runs
the same check before `git commit`; the git hook is what stops a terminal
commit from bypassing it.

## Several checkouts and worktrees

All worktrees of a clone share one `.git/hooks/` folder. The pre-commit hook
runs the guard of the moskills install, not a file of the checkout, so it works
in each worktree:

| Checkout | What the pre-commit hook does |
| --- | --- |
| No `.moskills.json` | Nothing. The branch does not use the standard. |
| `.moskills.json`, install found | Runs the guard: conflict markers, blocked phrases, secrets, run proof. |
| `.moskills.json`, install not found | Prints one warning and lets the commit land. It refuses only when the checkout has runs, because their proof cannot be checked. |

The hook looks for the install in three places, in this order:

1. `MOSKILLS_ROOT`;
2. the path that `init` and `sync` record in `.git/moskills-root`, one file for the clone;
3. `moskills` on `PATH`.

It reads no path from a file of the checkout, so it runs no file of the project.

A project can keep `.claude/` and `.agents/` out of git. Then the managed files
exist only where moskills wrote them. The **local sync** gives each checkout
its files, with no `init` or `sync` typed there:

```sh
moskills sync --local
```

- **At `git worktree add`:** the post-checkout hook runs it when the checkout
  has `.moskills.json` and no managed files. This works for each agent and
  each tool that makes a worktree.
- **At session start:** `moskills notice` runs it first. The Claude Code
  plugin, the OpenCode plugin, the Antigravity hook and the line in `AGENTS.md`
  call `notice`. After a plugin update, the next session start in each checkout
  updates its files.

The local sync writes only paths that git ignores. It never changes
`.moskills.json`, `CLAUDE.md`, `AGENTS.md`, `.gitignore` or any other tracked
file, and it never creates `.claude/settings.local.json`. It keeps a managed
file that you edited and says so. It never replaces newer files with older
ones. It runs no file of the project. `MOSKILLS_NO_AUTOSYNC=1` turns both
triggers off.

It acts when git ignores `.claude/standard/.manifest.sum`. In a project that
tracks the managed files, git brings them to each checkout and the local sync
does nothing.

The version in `.moskills.json` changes only by a plain `moskills sync` and a
commit. Until that commit reaches a branch, `doctor` shows `OUTDATED` there
and `CLAUDE.md` imports the old list of standard files. Run `moskills sync`
once in one checkout, commit, and merge.

`moskills doctor` prints a `local sync:` line. In a clone with more than one
checkout it also prints a `worktrees:` line with counts. One more line names
each other checkout that is not current. Those lines do not change its exit
code.

On npm 11, installing Claude Code skips its postinstall unless that package's
scripts are allowed, so the `claude` binary never appears. Install it with:

```sh
npm i -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code
```

### Updating

Updates are automatic once auto-update is on for the marketplace. Third-party
marketplaces start with it off, so turn it on once, any of these ways:

- run `/moskills-doctor` and answer yes when it offers automatic updates;
- `/plugin` → **Marketplaces** → moskills → enable auto-update;
- or add this to `~/.claude/settings.json` (the one-line install and
  `moskills plugin-autoupdate` write it for you):

```json
{
  "extraKnownMarketplaces": {
    "moskills": {
      "source": { "source": "github", "repo": "Mouad1/moskills" },
      "autoUpdate": true
    }
  }
}
```

Until it is on, the session-start line tells you when a newer moskills is
available (checked once a day; `MOSKILLS_NO_UPDATE_CHECK=1` turns it off). Claude Code then pulls every new release from
`main` at session start. A release is picked up only when `version` is bumped
(the test suite keeps `VERSION`, `plugin.json`, `marketplace.json` and the
CHANGELOG in step).

To update by hand instead:

```text
/plugin marketplace update moskills
/plugin update moskills@moskills
```

Each project keeps its own standard version in `.moskills.json`. At session
start the plugin compares it with the installed plugin and, when they differ,
shows one line:

```text
moskills standard v0.6.0 is older than the plugin v0.6.2: run /moskills-sync
```

Then, inside that project:

```text
/moskills-sync
```

`/moskills-doctor` reports drift: outdated version, hand-edited managed files,
missing project files. It also checks that the plugin updates itself. `moskills notice --target <path>` prints the same
one-line check from a terminal.

### Developing moskills locally

Keep your normal install on the GitHub marketplace and load a working copy
for one session only:

```sh
claude --plugin-dir ~/path/to/moskills
```

Do not register a working clone as a directory marketplace: Claude Code would
install whatever branch happens to be checked out. The session-start notice,
`/moskills-doctor` and setup warn when the moskills marketplace points anywhere
other than GitHub, with the commands to switch back. Set
`MOSKILLS_LOCAL_PLUGIN=1` to silence that warning while you develop on purpose.

## Many projects: fleet sync

A project that tracks `.claude/` in git changes its standard version only by
`moskills sync` and a commit. With many projects, `moskills fleet sync` does
that work on one server and opens one pull request for each project. The merge
stays your decision.

1. Make a private git repository with one file, `moskills-fleet.json`:

   ```json
   {
     "version": 1,
     "projects": [
       { "repo": "owner/api" },
       { "repo": "owner/web", "base": "develop" },
       { "repo": "owner/old-tool", "sync": false },
       { "path": "/home/me/projects/local-only" }
     ]
   }
   ```

   | Field | Meaning | Default |
   | --- | --- | --- |
   | `repo` | `owner/name` on `github.com` | one of `repo` or `path` |
   | `base` | The branch that the pull request goes to | the default branch |
   | `sync` | `false`: report only, never a pull request | `true` |
   | `path` | A local clone with no remote: report only | none |

2. On the server, sign in to GitHub with a fine-grained token. Give it these
   repositories only, with Contents and Pull requests write and no Workflows
   permission.

   ```sh
   gh auth login --with-token < token-file
   ```

3. Try it, with no push and no pull request:

   ```sh
   npx -y moskills@latest fleet sync --registry https://github.com/owner/fleet.git --dry-run
   ```

4. Run it each day (Linux, systemd):

   ```sh
   npx -y moskills@latest fleet schedule --registry https://github.com/owner/fleet.git
   loginctl enable-linger
   ```

Each run gets moskills from npm, and works only when that install is the npm
`latest` version. For each project it prints one line:

| Line | Meaning |
| --- | --- |
| `pull request #N: vX -> vY` | A new pull request. `needs decision` follows when you edited a managed file: the pull request is a draft and its text shows the diff |
| `pull request open #N` | The pull request of this version waits for you |
| `merged #N, base still vX` | The base branch does not show the merge yet |
| `declined vY (#N)` | You closed that pull request. The next version gets a new one |
| `branch without pull request: …` | Delete the branch it names to retry |
| `current vX` / `project newer: …` | Nothing to do |
| `not installed` | The base branch has no `.moskills.json`. The job never runs `init` |
| `behind: vX -> vY (sync off)` / `report only: vX (no remote)` | Report only |
| `error: …` | The run continues with the next project and exits 1 at the end |

The log of the last run is in `~/.cache/moskills/fleet/last-run.log`. Two
servers with the same registry do not open two pull requests: the branch name
holds the version, and the push refuses an existing branch.

## OpenCode V2

OpenCode V2 discovers project commands in `.opencode/commands/`, local plugins
in `.opencode/plugins/`, skills in `.agents/skills/`, and instructions in
`AGENTS.md`. moskills writes each of those directly; it does not edit
`opencode.json(c)` and does not duplicate skills under `.opencode/skills/`.

```sh
npm install -g moskills
cd your-project && moskills init --opencode
```

`--opencode` implies `--agents`, so the same command also installs the project
skills and the managed `AGENTS.md` block. On an existing project, use
`moskills sync --opencode`. The opt-in is remembered as `"opencode": true` in
`.moskills.json`, so later plain `moskills sync` runs keep the native assets.

The native layer has three parts:

- `.opencode/commands/*.md` mirrors the moskills slash commands with OpenCode
  frontmatter and `$ARGUMENTS`.
- `.agents/skills/` holds the project skills that OpenCode discovers.
- `.opencode/plugins/moskills/index.js` is auto-discovered by OpenCode. It calls
  the installed CLI for `context`, `notice`, `commit-gate`, and `visual-flag`.
  Saved notes and version notices join the model context once per session. A
  `git commit` is denied only when `commit-gate` returns deny JSON. A successful
  UI edit runs `visual-flag`.

These plugin hooks are **soft gates**. They apply while OpenCode is the host.
The Git pre-commit hook remains the hard gate for every terminal commit and
every other agent. If the plugin cannot start the CLI, it fails open and does
not deny the action.

To install commands without the plugin, add `--no-opencode-plugin`:

```sh
moskills init --opencode --no-opencode-plugin
```

`--no-hooks` is separate: it skips only the two Git hooks. `--no-opencode-plugin`
is saved as `"opencode_plugin": false` in `.moskills.json`, so a later `sync`
and the local sync leave the plugin out; `sync --opencode` brings it back. On a machine
with `~/.config/opencode`, `moskills link` also links the global skills into
`~/.config/opencode/skills`; `moskills unlink` removes only moskills links.
Start a new OpenCode session after `init` or `sync` so it loads the new commands
and plugin.

## Other agents (Antigravity, Codex, …)

moskills skills are plain `SKILL.md` folders, so any agent that reads that
format can use them. No Claude Code needed.

**1. Install once: paste one line in a terminal.**

```sh
curl -fsSL https://raw.githubusercontent.com/Mouad1/moskills/main/install.sh | sh
```

It downloads moskills to `~/.moskills` (with git when available, otherwise a
plain download), adds the `moskills` command to `~/.local/bin`, then asks up to
three questions. Enter accepts the default (yes):

1. Link moskills to the agents it found (Antigravity, Codex, OpenCode)?
2. Back up and replace old copies of moskills skills? (only asked if some exist)
3. Set up evolvebooks in `~/.evolvebooks`? (skipped when already configured)
4. Claude Code found: install the moskills plugin there too? (only asked if `claude` is installed)
5. Update moskills automatically every day? (macOS; on Linux it prints a cron line)

So one line gives you moskills and evolvebooks in every agent on the machine,
Claude Code included.

Prefer to read the script first:

```sh
curl -fsSL https://raw.githubusercontent.com/Mouad1/moskills/main/install.sh -o install.sh
less install.sh
sh install.sh
```

Running the line again is safe: it updates the install and re-checks the links.
`MOSKILLS_YES=1` accepts every default without asking.

Where the skills go:

| Agent | Global skills folder |
|---|---|
| Antigravity | `~/.gemini/config/skills/` |
| Codex (and `.agents` readers) | `~/.agents/skills/` |
| OpenCode V2 | `~/.config/opencode/skills/` |

They are links to `~/.moskills`, so every update reaches every agent at once.
Folders that are not moskills links are never touched without your yes; old
copies are backed up to `~/.moskills-backups/` first.

**2. Per project:**

```sh
moskills init --agents     # or: moskills sync --agents on an existing project
```

This also writes `.agents/skills/` and a managed block in `AGENTS.md`, which
Antigravity, Codex and OpenCode read at the start of a session. The block tells
the agent to run `moskills notice`, so version drift is reported there too.
`moskills init` suggests `--agents` when it sees an `AGENTS.md` or another agent.

For native OpenCode V2 commands and soft-gate hooks, use
`moskills init --opencode` instead. It implies `--agents`; see
[OpenCode V2](#opencode-v2).

The project must be the agent's workspace. The Antigravity IDE does this when
you open the folder; the `agy` CLI does not use the current directory by
default, so start it with `agy --add-dir .`.

**3. Day to day:**

| Command | Does |
|---|---|
| `moskills status` | In a project: five lines (Goal, Finished, Still not done, Blocker, Next). Elsewhere, or with `--verbose`: version, linked agents, command on PATH, daily update |
| `moskills setup` | Run the questions again (new agent installed, changed your mind) |
| `moskills self-update` | Update now instead of waiting for the daily run |
| `moskills uninstall` | Remove the links, the daily update and `~/.moskills` |
| `moskills evolvebook <command>` | Evolvebooks from the terminal: `setup`, `list`, `new`, `link`, `export`, `where` |
| `moskills run-state <command>` | Saved run progress with proof: `init`, `check`, `wrap`, `complete`, `resume`, `status`, `accept`, `dashboard`, ... Run `moskills run-state help` |

Requirements: `sh` plus git, curl or wget. macOS, Linux and WSL. For native Windows use the npm install (see [npm installation](npm-installation.md#native-windows)).
Automatic updates need the git install.

For development, keep a separate clone and do not point `MOSKILLS_HOME` at
it: `self-update` refuses to run on a branch other than `main` or with local
changes, and `uninstall` never deletes a folder it did not install.

## Configure evolvebooks

Your evolvebooks live in one folder, the **Home**. The first `/evolvebook`
command asks one question when none is set:

1. Default folder `~/.evolvebooks/` (recommended if unsure)
2. A folder inside your Obsidian vault (default subfolder `Evolvebooks/`)
3. Any other folder of markdown files
4. Only inside projects (`.evolvebooks/` in each repo)

Run it again anytime with `/evolvebook setup` (terminal:
`moskills evolvebook setup`). The Home is looked up in this order, first hit
wins:

| Order | Where | Use it for |
|---|---|---|
| 1 | `EVOLVEBOOKS_HOME` environment variable | A one-off or CI override |
| 2 | nearest `.evolvebooks.json` walking up: `{ "home": "<path>" }` | A repo or folder that points to shared books |
| 3 | `~/.config/evolvebooks/config.json` (written by setup) | Your normal choice |
| 4 | `~/.evolvebooks/` | The default |

Team books live in `<repo>/.evolvebooks/` and win over a personal book with
the same name. `moskills doctor` and `moskills status` show the Home;
`moskills init` tells you when it is not configured yet. Agents read and write
only inside the Home and `.evolvebooks/`: a Home inside an Obsidian vault
keeps the rest of the vault off-limits.

## Installed Files

```text
CLAUDE.md               # seeded once, imports the standard via marker block
.moskills.json          # installed standard version
tasks/                  # seeded todo + lessons files, project-owned
.claude/
  STATE.md              # project notes, tracked; the proof block changes only when proof does
  settings.local.json   # local settings, git-ignored
  standard/
    base.md
    delegation.md
    session-protocol.md
    .manifest.sum       # checksums of managed files, used by doctor
  commands/
    preview.md
    design-system.md
    align-intent.md
    shared-language.md
    system-map.md
    tdd.md
    diagnose.md
    checkpoint.md
    gatekeeper.md
    modular-build.md
    compress-input.md
    handoff.md
    project-dna.md
    learn.md
  skills/
    preview/
      SKILL.md
      scripts/
        start-server.sh
        stop-server.sh
        server.cjs
        helper.js
        frame-template.html
    design-system/
      SKILL.md
    align-intent/
      SKILL.md
    shared-language/
      SKILL.md
    system-map/
      SKILL.md
    tdd/
      SKILL.md
    diagnose/
      SKILL.md
    checkpoint/
      SKILL.md
    gatekeeper/
      SKILL.md
    modular-build/
      SKILL.md
    compress-input/
      SKILL.md
    handoff/
      SKILL.md
    project-dna/
      SKILL.md
      references/
        templates.md
    learn/
      SKILL.md
    evolvebook/
      SKILL.md
      book/             # files copied into each new evolvebook
      scripts/
        evolvebook.sh   # helper: home, index, repeat check, record, link, export
  hooks/
    agent-guard.sh
.agents/
  skills/             # with --agents or --opencode
.opencode/            # with --opencode
  commands/
    tdd.md            # OpenCode frontmatter + $ARGUMENTS
    ...
  plugins/
    moskills/
      index.js        # auto-discovered soft gates
.git/
  hooks/
    pre-commit        # skipped with --no-hooks
    post-checkout     # skipped with --no-hooks
  moskills-root       # path of the moskills install, for the hooks
```

## Uninstall

From your machine (Antigravity, Codex install): `moskills uninstall`. It
removes the links, the daily update and `~/.moskills`. Claude Code plugin:
`/plugin uninstall moskills@moskills`.

From one project: remove `.claude/` and `.moskills.json` from the target project, and delete the
moskills marker block (between `<!-- moskills:begin -->` and
`<!-- moskills:end -->`) from the root `CLAUDE.md` — the rest of that file and
`tasks/` are yours to keep. With `--agents`, also remove `.agents/skills/` and
the marker block in `AGENTS.md`. With `--opencode`, also remove
`.opencode/commands/` and `.opencode/plugins/moskills/` (then keep any other
commands or plugins you added there). If the Git hook was installed, remove
`.git/hooks/pre-commit` only if it is the moskills wrapper and not a custom
project hook.

