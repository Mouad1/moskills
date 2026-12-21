# Fleet sync: one pull request per project that is behind

Status: approved by the owner on 2026-12-20 ("take council and then build"), after council rounds 1 and 2. Size: project. Branch: `t3/fleet-sync-prs`, based on `main` (0.13.0).

## Problem

The owner's diagnosis of 2026-12-20 found that no project is current. All 16 checkouts in `/home/mouad/projects` that have `.moskills.json` record a version older than 0.13.0. The oldest record is 0.6.0 (cultiq).

1. A project that tracks its managed layer in git gets no automatic update. `moskills notice` stops at the local-sync test (`moskills:812`), because git does not ignore `.claude/standard/.manifest.sum`. This is the approved rule of `docs/specs/2026-12-16-automatic-local-sync.md`: an automatic step never changes a tracked file.
2. A project with a local layer updates its files at session start. But its `.moskills.json` keeps the old version until a person runs `moskills sync` and commits (kidp: layer 0.13.0, record 0.12.1).
3. So, at each session start, the agent prints `moskills standard vX is older than the plugin vY: run /moskills-sync`. The owner must run the sync by hand in each project, on a clean tree, and commit.
4. Many working trees are not clean (voice-product 74 changed files, jobpilot 71, tubemauto 57). A sync in such a tree mixes the standard with the work of the owner.

The owner chose option C of the diagnosis: a scheduled job opens one pull request per project. The owner then reviews and merges each pull request. The owner added three points:

- The job runs on minisforum. Its design must also work for a company, with many servers.
- One list in its own GitHub repository names the projects. Later, MoOS generates that list from its project cards.
- The runner gets moskills from npm.

## Goal

When a new version of moskills is on npm, each project in the list gets one pull request that brings its standard to that version. No person runs a sync. No working tree of a person changes. Only the owner merges.

## Words

| Word | Meaning |
| --- | --- |
| registry | The file `moskills-fleet.json`. It lists the projects. |
| registry repository | A git repository that holds the registry. For the owner: the new private repository `Mouad1/fleet`. |
| runner | One server that runs `moskills fleet sync` on a schedule. |
| work clone | A clone that the runner keeps in its cache folder. A person never works in it. All its worktrees belong to the job. |
| sync branch | The branch `chore/moskills-sync-v<version>`, for example `chore/moskills-sync-v0.13.0`. |
| record version | The version in `.moskills.json` on the base branch of the remote. |
| target version | The `latest` tag of the npm package `moskills`. |

## Chosen approach

```mermaid
flowchart TD
  T[systemd timer on the runner, daily] --> U[npx -y --prefer-online moskills@latest]
  U --> G{install = npm latest?}
  G -->|no| X[exit 1: no pull request]
  G -->|yes| R[Pull the registry repository, read moskills-fleet.json]
  R --> E[For each project]
  E --> V{Record version on origin base branch?}
  V -->|equal| C[report: current]
  V -->|newer| K[report: project newer]
  V -->|no .moskills.json| N[report: not installed]
  V -->|older| Q{Sync pull request or branch on the remote?}
  Q -->|open, merged or declined| O[report it, no change]
  Q -->|branch, no pull request| Z[report: branch without pull request]
  Q -->|none| W[work clone: detached worktree from origin base]
  W --> S[path check, moskills sync, check record, doctor]
  S --> P[commit, push only if the branch is new, open pull request]
  P --> H{Kept hand-edited files?}
  H -->|yes| D[title prefix needs decision, draft when GitHub allows it]
  H -->|no| M[ready pull request]
  D --> OW[Owner reviews and merges]
  M --> OW
  E -->|entry has path| L[report only: read the local clone]
```

The diagram shows one run of the job, for each project of the registry.

Three layers, each with one owner:

1. **moskills** owns the registry format and the command `moskills fleet sync`. It works without MoOS, for any user or company. The runner gets moskills from npm, so it runs only released versions.
2. **The registry repository** holds the list. Each runner reads the same file. For a company, one registry repository per organisation.
3. **MoOS** can generate the registry from its project cards later. That work is a separate MoOS change and is not in this spec.

Three other approaches are not chosen:

- **Scan local folders, as `doctor --all` does.** A runner then sees only the projects that it has cloned, and two runners can disagree.
- **A workflow in each repository that runs `npx moskills@latest` and opens the pull request.** It needs no runner, but it fails for five reasons (owner review, 2026-12-20):
  - `GITHUB_TOKEN` cannot change files in `.github/workflows/`, so the workflow cannot update itself.
  - Each repository needs one manual sync to get the workflow. That is the step this work removes.
  - A pull request that `GITHUB_TOKEN` opens starts no other workflow, so CI does not run on it. The fix is a token secret in each repository.
  - Each repository needs the setting "Allow GitHub Actions to create pull requests".
  - Each repository runs the package with write access to its contents.
- **Search a GitHub user or organisation for `.moskills.json`.** It needs many API calls and gives no place to turn off one project. The registry can add this later.

## Design

### 1. The registry

`moskills-fleet.json`, at the root of the registry repository:

```json
{
  "version": 1,
  "projects": [
    { "repo": "Mouad1/soukpay" },
    { "repo": "Mouad1/acme-api", "base": "develop" },
    { "repo": "Mouad1/kidp", "sync": false },
    { "path": "/home/mouad/projects/voice-product" }
  ]
}
```

| Field | Meaning | Default |
| --- | --- | --- |
| `version` | Format version of the file. The command refuses a version that it does not know. | required, `1` |
| `projects[].repo` | `owner/name` on `github.com`. | one of `repo` or `path` |
| `projects[].base` | The branch that the pull request goes to. | the default branch of the remote |
| `projects[].sync` | `false`: report only, never a pull request. | `true` |
| `projects[].path` | A local clone with no remote. Report only (section 2). | none |

Checks of each entry. The command reports a bad entry by its index, and continues with the next entry:

- exactly one of `repo` and `path`;
- `repo` matches `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`, and no part is `.` or `..`;
- `base` passes `git check-ref-format --branch`;
- `sync` is a boolean; `path` is an absolute path;
- no two entries name the same `repo` or the same `path`.

`--registry` takes a file path or a git URL. The command refuses a URL that holds a user name or a password (`https://user:token@…`). For a git URL, the runner keeps a clone in the cache folder, and does `git fetch` and `git reset --hard refs/remotes/origin/<default branch>` in it before each run. For a `github.com` URL, the `gh` check of section 2 runs first, because the fetch needs its credentials. A registry that cannot be read or parsed stops the run with exit code 1, before any project.

Only `github.com` is supported. Other hosts are a later change.

### 2. `moskills fleet sync`

```text
moskills fleet sync --registry <file|git URL> [--dry-run] [--only owner/name]
```

- `--dry-run`: decide each action and print it. Make no commit, no push and no `gh` write. It may clone and fetch into the cache folder, because it must read each record version.
- `--only`: run one project of the registry. It matches `repo`. An unknown name is an error. `--only` and `--registry` with no value, an empty value or a value that starts with `-` stop the command before the lock, with exit 1.

Checks before the first project. Each failure prints one line with the fix and exits 1:

- The install version equals the target version (section 4).
- `git config user.email` gives a value.
- When the registry has a `repo` entry that will run: `gh` is on `PATH` and `gh auth status` exits 0.

For each project, in the order of the registry, the first row that matches wins:

| State | Action | Report line | Error |
| --- | --- | --- | --- |
| Bad entry | none | `error: <reason>` | yes |
| `path` entry, folder not on this runner | none | `skip: not on this runner` | no |
| `path` entry | read `.moskills.json` of its base (`base`, else `main`, else `master`) with `git show` | `report only: vX (no remote)` | no |
| Remote cannot be read (auth, network, no repository, time limit) | none | `error: <first line of the message>` | yes |
| No `.moskills.json` on the base branch | none | `not installed` | no |
| `.moskills.json` is there but cannot be read, is not JSON, or has no valid version | none | `error: <reason>` | yes |
| Record version equals the target | none | `current vX` | no |
| Record version is newer than the target | none | `project newer: vX, target vY` | no |
| `sync: false` | none | `behind: vX -> vY (sync off)` | no |
| A pull request from the sync branch is open | none | `pull request open #N` | no |
| A pull request from the sync branch was merged | none | `merged #N, base still vX` | no |
| A pull request from the sync branch was closed without a merge | none | `declined vY (#N)` | no |
| The sync branch exists on the remote with no pull request | none | `branch without pull request: delete chore/moskills-sync-vY to retry` | no |
| Otherwise | sync and open a pull request (section 3) | `pull request #N: vX -> vY` or `pull request #N: vX -> vY, needs decision (2 kept files)` | no |

One `gh pr list -R <owner/name> --head <sync branch> --state all --json number,state,mergedAt,url,headRepositoryOwner` call finds the pull request. The command keeps only results whose `headRepositoryOwner` is the owner of `repo`, so a pull request from a fork does not count.

The command never runs `moskills init`. To install the standard in a project stays a step of a person.

### 3. One sync, in the work clone

1. The work clone is `<cache>/fleet/github.com/<owner>/<name>`. `<cache>` is the moskills cache folder that `latest_version` uses: `MOSKILLS_CACHE_DIR`, else `${XDG_CACHE_HOME:-~/.cache}/moskills`. The command checks that the resolved path is inside `<cache>/fleet`. The first run clones it with `GIT_LFS_SKIP_SMUDGE=1` and `--template=`. The empty template folder keeps the hooks of the runner out.
2. At the start of each project, the command removes each linked worktree of the work clone. These are the entries of `git worktree list --porcelain` after the first one, which is the clone itself. It uses `git worktree remove --force`, then `git worktree prune`. Then it does `git fetch --prune origin`, and resolves `refs/remotes/origin/<base>` to one commit ID. The record read and the checkout use that ID, never the short name `origin/<base>`, which can also match a tag.
3. It adds a detached worktree in a new temporary folder: `git worktree add --detach <tmp> <commit ID>`. No local branch exists, so a killed run cannot block the next run.
4. **Path check.** `sync` writes, appends to and removes files at many paths. The command refuses the project with `error: unsafe path: <path>` when:
   - a line of the tracked `.claude/standard/.manifest.sum` names an absolute path or a path with a `..` part. The command reads the path as the shell does: after the first two spaces, whatever the length of the hash;
   - a line of that file names a path that goes through a tracked symbolic link, anywhere in the project;
   - git tracks a symbolic link (mode `120000` in `git ls-tree -r <commit ID>`) at the root of the project, or anywhere under `.claude/`, `.agents/` or `.opencode/`. The root holds `.gitignore`, `.moskills.json`, `CLAUDE.md`, `AGENTS.md` and their temporary files.
5. It runs `moskills sync --target <worktree>` of this install, without `--force`, with `MOSKILLS_NO_AUTOSYNC=1`. The sync runs migrations of the install. It runs no file of the project.
6. It reads `.moskills.json` in the worktree. A version other than the target gives `error: sync did not update .moskills.json`. For example, `write_manifest` keeps the file when Node.js cannot merge it.
7. It runs `moskills doctor --target <worktree>`. A doctor failure does not stop the pull request: the body shows it.
8. When `git status --porcelain` is empty, it reports `current vY (no file changed)` and stops.
9. It commits all changes. The message is the subject `chore: sync moskills standard vX -> vY`, an empty line, and the trailer `Moskills-Fleet: vY`. The git identity is the one of the runner. The commit uses `-c commit.gpgsign=false`.
10. It pushes with `git push --porcelain --force-with-lease=refs/heads/<sync branch>: origin HEAD:refs/heads/<sync branch>`. The empty expected value makes git refuse the push when the branch exists. The command reads the status flag of the ref line:
    - `*` (new ref): go on to step 11.
    - `!` with `stale info`, `fetch first` or `already exists`: report `branch exists` (not an error).
    - `=` (the remote has the same commit, from a second runner): run the `gh pr list` call again, and report what it finds.
    - each other result, and an auth or network failure: `error`.
11. It writes the pull request body to a file (section 3.1) and opens the pull request with `gh pr create -R <owner/name> --base <base> --head <sync branch> --title <title> --body-file <file>`.
    - When the sync kept hand-edited files, the title starts with `[needs decision] `, and the command adds `--draft`. When GitHub refuses the draft (draft pull requests need a paid plan in a private repository), the command opens the same pull request without `--draft`.
    - When `gh pr create` fails because a pull request for the branch exists (a second runner), the command runs the `gh pr list` call again and reports `pull request open #N`.
12. It removes the temporary worktree, also after an error.

The job never writes to a folder that a person uses, and never merges.

#### 3.1 The pull request body

- The version change.
- The CHANGELOG lines between the two versions: each `## x.y.z` above the record version, up to the target version, with its first line. `## Unreleased` is left out.
- The doctor result: only its status lines. The command replaces the worktree path with `.` and the home folder with `~`.
- Kept files. The sync prints two kinds of warning (`moskills:751`, `moskills:419`). One file can get both. The command counts each path once, and the retired warning wins:
  - `kept retired managed file you edited`: the body names the file and says that this version ships no template for it.
  - `hand-edited managed file kept` only: the body shows `git diff --no-index <template> <file>`, with repository paths. Exit code 1 of that diff is the normal result.
- For kept files, the two choices of `/moskills-sync`: overwrite with `moskills sync --force`, or keep the edit and port it into moskills.
- When an older sync pull request is open (head `chore/moskills-sync-v*`), its number. The job does not close it.
- The line `Opened by moskills fleet sync. Merge is your decision.`
- Size: at most 60,000 characters. The command cuts each diff, and adds a note where it cut.
- Before the call, the command scans the body with the built-in scanner (`scanText` of `lib/secret-scan.cjs`). On a finding, it removes all diffs from the body and adds a note. Then it scans the body again. On a second finding, the body is a fixed text: the version change, the number of kept files, and `Details left out: the secret scan found a match.`

### 4. Many runners, and trust

- Each runner decides from the remote, not from local state. The sync branch name holds the version, and the push refuses an existing branch. So two runners never push twice, and a second runner finds the work of the first.
- The target version is the `latest` tag of the npm package `moskills`, not the `VERSION` file on GitHub `main`. `main` can have a new `VERSION` before the owner publishes it.
- `fleet sync` reads `<registry>/moskills/latest` fresh at each run. `<registry>` is `npm_config_registry`, else `https://registry.npmjs.org`. Tests set `MOSKILLS_FLEET_LATEST_URL` (an `http` URL or a file path).
- The install version must equal the target version. Otherwise the run opens no pull request: `install vA is not the latest vZ`, exit 1. So a runner never opens a pull request for an unreleased or an old version.
- When `fleet sync` cannot read the target version, it opens no pull request and exits 1.
- No prompt, no hang. Each git and `gh` call has `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` and `GH_PROMPT_DISABLED=1`. Each call has a time limit: 120 s for a network call, 600 s for `sync`, `doctor` and `commit`. At the limit, the command stops the process and reports `error: time limit`. `sync`, `doctor` and `commit` run in their own process group. The command stops that whole group when the call returns, so no helper outlives the limit. A `doctor` at its limit stops the project: no push.
- Hooks. Each process that the command starts has `MOSKILLS_NO_AUTOSYNC=1`. `clone`, `fetch` and `worktree add` run with `-c core.hooksPath=/dev/null`, so no hook runs. Only `commit` runs a hook, with `-c core.hooksPath=<work clone>/.git/hooks`. `sync` and `doctor` get the same hooks folder through `GIT_CONFIG_COUNT`, so a global `core.hooksPath` of the runner cannot stop `sync` from installing the hook. The pre-commit hook that `sync` wrote there runs the guard of the install.
- Git credentials come from `gh` for each call: `-c credential.helper= -c 'credential.helper=!gh auth git-credential'`. The command does not change the git configuration of the runner. It never writes a token to a file, and never prints one.

**Trust.** The runner runs the npm package `moskills` with write access to each repository of the registry. The limits:

- The token is fine-grained, or a GitHub App, for the registry repositories only, with Contents and Pull requests write and no Workflows permission. The default scopes of `gh auth login` are too wide.
- Base branches have branch protection, so the token cannot change them.
- The owner publishes `moskills` with two-factor authentication.

A separate process without credentials for the sync gives no protection here. The job itself comes from the same package, and both run as the same user.

### 5. The runner on minisforum

- The install comes from npm at each run: the service runs `npx -y --prefer-online moskills@latest fleet sync --registry <git URL>`. No clone of moskills stays on the runner. The runner needs Node.js 18+, `git` and `gh`.
- `moskills fleet schedule --registry <git URL>` writes a systemd user service and timer. `ExecStart` runs the absolute path of `npx` with no shell. The URL may hold only letters, digits and `. _ ~ : / @ + -`; any other character stops the command with exit 1. The unit file doubles `%` and `$`. The timer runs daily at 07:30, `Persistent=true`, so a missed run happens at the next start. It works from each install: npm, plugin or git clone. The unit sets `PATH` to the folders of `node`, `npx`, `gh` and `git` that `fleet schedule` found.
- The log of each run goes to `<cache>/fleet/last-run.log`. Each run replaces it.
- `fleet schedule` prints two setup steps for a person, and runs neither:
  - `loginctl enable-linger`, so that the timer runs without a login;
  - the fine-grained token: `gh auth login --with-token`.

### 6. The first registry

The owner approved the new private repository `Mouad1/fleet`. Its first `moskills-fleet.json` lists the projects of the diagnosis that have `.moskills.json`:

- with a remote: `Mouad1/agentic-moos`, `Mouad1/cultiq`, `Mouad1/jobpilot`, `Mouad1/kidp`, `Mouad1/mortfolio`, `Mouad1/mostudio`, `Mouad1/soukpay`, `Mouad1/tubemauto`;
- with no remote, report only: `pantry-to-plate`, `voice-product`.

jobpilot, mostudio and pantry-to-plate do not track `.moskills.json` (diagnosis, 2026-12-20). The job reports `not installed` for them until a person commits that file.

The other worktrees of a clone (agentic-moos-cf, mortfolio-diagrams, soukpay-demo, and others) are not entries. They get the change when their branch takes the base branch.

### 7. Text

- `moskills --help`, `docs/command-reference.md`, `docs/install.md` (new section "Many projects: fleet sync"), `docs/lifecycle.md`.
- `CHANGELOG.md` under `## Unreleased`.
- The npm launcher `bin/moskills.cjs` passes `fleet` through.

### 8. The npm launcher keeps the choices of the project

Today `bin/moskills.cjs:78` adds `--agents` to each `init` and `sync`. `resolve_choices` then turns on the other agents, also when `.moskills.json` has `"agents": false`. So a `sync` from npm adds the `AGENTS.md` block and `.agents/skills/` to a project that left them out (soukpay).

The launcher adds `--agents` to `init` only. A `sync` from npm then keeps the value in `.moskills.json`, as a `sync` from the plugin does. `sync --agents`, typed by a person, still turns the agents on.

### 9. `retire_managed` refuses unsafe paths

`retire_managed` (`moskills:405`) removes each file that `.manifest.sum` names and the install no longer ships. The project supplies that file. Each `sync` now skips some lines, not only the fleet. It skips a path that is absolute or has a `..` part. It also skips a path that is not under `.claude/`, `.agents/` or `.opencode/`, or goes through a symbolic link. `drift_lines`, which `doctor` and `sync` use to find edited files, skips the same lines, so neither reads a file out of the project.

## Error handling

- An error in one project never stops the other projects. The run ends with exit code 1 when one project has `error`, else 0.
- The command removes each temporary worktree in a `finally` block. A killed run leaves a worktree, and the next run removes it (section 3, step 2).
- An offline runner: the target version cannot be read, so the run exits 1 before any project.
- A commit that the pre-commit hook refuses (for example a secret pattern in a template): the project reports `error: commit refused: <first line>`. Nothing is pushed.
- Two runs on one runner at the same time. When `flock` is on `PATH` (util-linux, on each Linux runner), the command runs itself again under `flock -n <cache>/fleet/.lock`. The kernel releases that lock when the process stops, so no lock stays after a crash. A second run prints `another fleet sync is running` and exits 0.
- With no `flock` (for example on macOS), the command uses a lock folder with the process ID and the host name in it. It never takes over an old lock. A lock whose process is gone gives `stale lock: remove <path>` and exit 1, so the log shows it. A lock folder with no valid owner file (a run that stopped between the two steps) gives `lock without a valid owner: remove <path>` and exit 1. A run removes the lock folder only when the owner file still names it.
- `branch exists`, `branch without pull request`, `declined`, `merged`, `project newer`, `not installed`, `sync off` and `skip` are not errors.

## Testing

Spike before the build: 2026-12-20, on the instabox VM `moskills-test`, with Node 22 and local bare remotes. The npm-runner path, done by hand, passes 17 of 17 checks:

- A project at 0.9.4 gets v0.13.0 from `npx moskills@latest sync`.
- The commit lands through the pre-commit hook, and the sync branch reaches the remote.
- The clone of the person, with uncommitted work, stays byte-identical.
- The sync keeps a hand-edited file and reports it.
- The run reproduces the bug of section 8. npm `sync` changed `"agents": false` to `true`, and added `AGENTS.md` and `.agents/`. The shell script of the same package did not.

Test first, in a new file `tests/fleet-sync.test.cjs`, added to `npm test`. The fixture has bare git repositories as remotes, and a fake `gh` on `PATH`. The fake `gh` writes each call to a log and answers from a JSON file. No test calls GitHub. Each rule of section "Rules" has one named test. The full suite runs on the instabox VM `moskills-test`. One real run on minisforum with `--dry-run` comes before the first real run.

## Non-goals

- No automatic merge. No approval of a pull request.
- No change to a working tree of a person, and no `moskills init` in a project.
- No search of a GitHub organisation, and no host other than `github.com` (later).
- No macOS launchd agent, and no `last-run.json` for a dashboard (later, with the MoOS change).
- No recovery of a branch without a pull request: the report names it, and a person deletes it.
- No MoOS change in this branch. The generator of the registry from the project cards is a later MoOS change.
- No change to `moskills notice` and to the local sync. A line that names the open sync pull request is a later change: it needs a network call at session start.
- No change to `~/.local/bin/moskills`, which points to the work checkout. The runner uses `npx`.
- No release, version bump or npm publish in this branch.

## Rules

Rules MSK-045 to MSK-066 in `docs/rules.md`, state `accepted` (owner: "take council and then build", 2026-12-20).

## Calls made by the author

- The command name is `moskills fleet sync`, with `fleet schedule` next to it.
- The registry is JSON, like `.moskills.json`, so the command is `lib/fleet.cjs` (Node.js). The shell script passes `fleet` through in the early `case`, next to `driver` and `trace` (`moskills:1908`). `bin/moskills.cjs` adds `fleet` to its allowed list.
- The sync branch name holds the target version. That is how runners agree without shared state.
- An open older sync pull request is named, not closed. To close it is the owner's choice.
- A pull request closed without a merge means "not this version for this project". The next version gets a new pull request.
- The commit has the git identity of the runner and no AI attribution lines: a program makes it, not an agent.
- The runner uses the npm package through `npx -y --prefer-online moskills@latest` (owner choice, 2026-12-20). It runs only released versions.
- Daily at 07:30, with `Persistent=true`.
- Each entry of the first registry uses the default branch of its remote (`main` for all eight). cultiq has work on `preprod`; its pull request still goes to `main`.

## Council review

Round 1, 2026-12-20. Providers: 2 of 3 (Anthropic, OpenAI). The Google delegate stopped: its Antigravity quota was used up.

| Delegate | Provider | Model | Round 1 | Round 2 |
| --- | --- | --- | --- | --- |
| D1 | Anthropic | claude-opus-5-5 | 7/10 (CHANGES) | 8/10 (CHANGES) |
| D2 | OpenAI | gpt-6.3-astra | 5/10 (CHANGES) | 7/10 (CHANGES) |

Round 2: D1 8/10 (CHANGES: two shoulds, both fixed: the lock, D1-15; the path check, D1-16). D2 7/10 (CHANGES). All its findings are fixed:

- hooks during clone and worktree (D2-02), the path check (D2-01), the push result (D2-06);
- kept files counted once (D2-10), the second secret scan (D2-11), the lock (D2-17);
- linked worktrees only (D2-18), the commit ID of the base (D2-19).

D1-17 and D1-18 (nits) are fixed too.

Round 3 (the last round) reviewed the code: D1 8/10 (CHANGES), D2 5/10 (CHANGES). All findings are fixed, each with a test that fails without the fix:

- a manifest line through a link (D2 R3-01);
- a short-hash line that the check read as empty (D1 R3-1). `doctor` no longer reads those lines either;
- the schedule URL in `sh -c` (D2 R3-02, D1 R3-3): now no shell and a list of allowed characters;
- `--only` with no value ran every project (D2 R3-03);
- a link in the cache folder (D2 R3-04);
- a global `core.hooksPath` of the runner left the commit with no guard (D2 R3-05, D1 R3-2);
- a `.moskills.json` that cannot be read gave `not installed` (D2 R3-06);
- a lock folder with no owner file blocked each run (D2 R3-07, D1 R3-4);
- a time limit stopped only the first process; a `doctor` time limit still pushed (D2 R3-08);
- a NUL in an entry stopped the registry check (D2 R3-09); the body cut kept too little room for its end (D2 R3-10);
- the error line was the last line, not the first (D2 R3-11, D1 R3-6);
- tests: a run killed during `sync`, all objects of a dry run, "already exists", the same commit, a hook that refuses (D2 R3-12, D1 R3-5).

Declined: D2-03 (a separate process without credentials for the sync). Reason: section 4, "Trust".
