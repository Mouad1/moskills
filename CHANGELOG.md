# Changelog

## Unreleased

### Added

- **One roadmap that a tool checks and draws (`moskills roadmap init|check|draw`).** `docs/roadmap.md` holds one table with the steps of the product: state, next action, the steps that come first, and the rules that prove it. `draw` makes a coloured picture, `docs/roadmap.svg`, and a short overview. `check` exits 1 when a step is `done` but one of its rules has no check, when a step needs an unfinished step, or when the picture is old. The standard and `/checkpoint` now tell the agent to keep the table current. No project gets the file by itself, and an existing roadmap in prose stays as it is. Decision: `docs/specs/2026-12-28-roadmap.md`.

## 0.14.0

### Added

- **One pull request for each project that is behind (`moskills fleet sync`).** Since 0.13.0, a project that tracks `.claude/` in git changes its standard only by `moskills sync` and a commit. The new command reads a list of projects, `moskills-fleet.json`, from a file or a private git repository. For each project that is behind the npm `latest` version, it syncs a clone in the cache folder and pushes `chore/moskills-sync-v<version>`. Then it opens one pull request with the CHANGELOG lines and the `doctor` result. A managed file that you edited makes the pull request a draft marked `[needs decision]`, with the diff. It never merges, never runs `init`, never pushes to a branch that exists, and runs only when the install is the npm `latest` version. `moskills fleet schedule` writes a daily systemd user timer that runs it through `npx`. Details: "Many projects: fleet sync" in `docs/install.md`; decision: `docs/specs/2026-12-20-fleet-sync-prs.md`.
- `moskills contract list|show|check` validates ten skill outputs locally. The Claude plugin can request one correction for incomplete review reports with `MOSKILLS_SKILL_CONTRACTS=1`.
- Seven review cases check for missed bugs, false alarms, data loss and missing diffs. The plugin now loads the full skills without duplicate shortcut names.

- `/diff-review` checks a patch for regressions and missing proof. `moskills run-state diff-report` maps changed files to passing checks. Add `--base origin/main --pr` to compare only the committed branch with its proof.
- Maintainers can run `npm run skill-size` to measure each skill's frontmatter and body in bytes.

- **Hardened visual proof check (`lib/image-check.cjs`, `--shot`, `--blank-ok`):** passing `visual-<task>` checks in `moskills run-state ingest-evidence` now require at least one real, fresh screenshot via `--shot <path.png>`. The zero-dependency decoder validates PNG (including color type 3 palettes), JPEG, WebP, and GIF headers, bounds PNG inflation against decompression bombs, rejects tiny (<200×200px), stale, or monochrome blank PNGs unless `--blank-ok "<reason>"` is given, and stores shot hashes in `metadata.shots` so proofs remain portable even if the screenshot file is later deleted. Existing pre-upgrade visual records stay valid on read.
- **Red-proof history (`seen failing: yes|never`):** `moskills run-state wrap` preserves `red` metadata inside `<checkId>.json` when a real failure (exit 1–125, excluding exit 126 or higher and spawn errors) precedes a passing run of the same task, check ID, and command, redacting secrets from the saved output tail and command via `redactText` in `lib/trace.cjs`. The proof brief reports `seen failing: yes` or `seen failing: never` per wrapped check.
- **SHA-256 context trust fences (`lib/trust-fence.cjs`, `context --fenced`):** `moskills context --event` and `moskills context --fenced` (now used by Claude Code, OpenCode, and Antigravity hooks) wrap untrusted project notes and run fields in a 20-hex SHA-256 fence while keeping trusted CLI directives (`Record proof:`, `No run yet:`, driver routing, `Next step:`) outside the fence. `templates/managed/delegation.md` and `/council-loop` also mark repository text as untrusted data.
- **Strict CLI flag validation and `lib/skill-lint.cjs`:** `moskills run-state` validates flags strictly before `--` against an authoritative `COMMAND_SPECS` table, exits 1 before mutating state on typos with a closest-match suggestion, and documents all supported flags in `--help`. `tests/cli-docs.test.cjs` checks shipped skills, managed rules, and docs for CLI drift and security hygiene (hidden Unicode characters, permission-bypass flags, prompt-injection phrases, and skill pipe-to-shell commands).
- **Finished-product and must-not-break checklists:** `/preview`, `builder-check.md`, and `/align-intent` now check project specs for reload persistence, empty states, failure recovery, repeated-action safety, fresh-clone setup, and one domain-critical **Must not break** rule in `docs/rules.md`.

### Fixed

- **`npx moskills sync` turned on the other agents.** The npm launcher added `--agents` to each `sync`, so a project with `"agents": false` got `AGENTS.md` and `.agents/`. Only `init` gets it now; `sync` keeps the saved choice.
- **`sync` and `doctor` follow no path out of the project** when they read `.claude/standard/.manifest.sum`. They now ignore a line with an absolute path or a `..` part. They also ignore a path outside `.claude/`, `.agents/` and `.opencode/`, or with a symbolic link on the way. Before, `sync` could remove such a file when its hash matched.

## 0.13.0

### Added

- **Each checkout gets its managed files without a person (`moskills sync --local`).** A project can keep `.claude/` and `.agents/` out of git. Before, the managed files then existed only in the checkout where `init` or `sync` ran, and a new worktree had none. The new mode installs or updates the managed files that git ignores in one checkout. Two triggers run it:
  - `moskills notice` runs it first, at session start. The Claude Code plugin, the OpenCode plugin, the Antigravity hook and the line in `AGENTS.md` call `notice`, so installed projects need no new file. After a plugin update, the next session start in each checkout updates its files.
  - A new Git `post-checkout` hook runs it at `git worktree add`, when the checkout has `.moskills.json` and no managed files.

  It writes only paths that git ignores. It never changes `.moskills.json`, `CLAUDE.md`, `AGENTS.md`, `.gitignore` or another tracked file, and it never creates `.claude/settings.local.json`. It keeps a managed file that you edited, never replaces newer files with older ones, runs no file of the project, and never fails. `MOSKILLS_NO_AUTOSYNC=1` turns both triggers off. The version in `.moskills.json` still changes only by a plain `moskills sync` and a commit. Details: "Several checkouts and worktrees" in `docs/install.md`; decision: `docs/specs/2026-12-16-automatic-local-sync.md`.
- **Native Antigravity adapter (#128):** `moskills init --antigravity` (or `sync --antigravity`) installs the standard as Antigravity rules in `.agents/rules/moskills-*.md`, the project skills in `.agents/skills/`, and the managed `AGENTS.md` block. It also writes `.agents/hooks.json` with a hook script that has no dependencies. The hook adds `context` and `notice` at session start, lets `commit-gate` deny a shell `git commit`, and runs `visual-flag` after a UI edit. It implies `--agents` and saves `"antigravity": true` in `.moskills.json`. `--no-antigravity-hooks` keeps rules and skills without `hooks.json`. `moskills link`, `unlink` and `status` also find the Antigravity folders of T3 Code. `moskills doctor` names Antigravity in its soft-lock report. Details: `docs/hosts.md`.
- **Live Flow view (#129):** `moskills trace` opens a local page (127.0.0.1 only) that shows each agent step and each moskills hook, skill, gate and proof as it happens, with what, where, when and why. The steps are saved in `.moskills/trace.jsonl`, with secrets removed before the write. The same view is at `/flow` in `moskills dashboard`. Claude Code, OpenCode and Antigravity record the steps through their hooks; `MOSKILLS_NO_TRACE=1` turns the record off. Details: `docs/trace.md`.
- **`moskills doctor` reports the other worktrees.** In a clone with more than one checkout, it prints one `worktrees:` line with counts. One more line names each other checkout that has no `.moskills.json`, no managed files, or files of another version. These lines do not change its exit code. A new `local sync:` line says which triggers are on.

### Changed

- **The Git pre-commit hook works in every worktree.** All worktrees of a clone share one hook. The old hook ran `.claude/hooks/agent-guard.sh` of the checkout, and refused each commit in a worktree without that file. The new hook runs the guard of the moskills install. In a checkout without `.moskills.json` it checks nothing. When it cannot find the install, it prints one warning and lets the commit land; it refuses only when the checkout has runs. `moskills sync` and the local sync replace the old hook; `moskills doctor` fails on the old hook and names the fix. moskills never changes a hook that another tool wrote, and writes no hook when `core.hooksPath` names a folder outside `.git`.
- **`moskills sync` installs the Git hooks.** Before, only `init` did. `sync` and the local sync now install the pre-commit and post-checkout hooks in a clone that has none.
- **`--no-hooks` is saved.** `init --no-hooks` writes `"hooks": false` in `.moskills.json`, and no later step installs a hook; `init --with-hooks` removes the line. A project installed with `--no-hooks` on 0.12.1 or older has no such line: it gets the two hooks at its next session start or `sync`. To keep them out, add `"hooks": false` to its `.moskills.json`.
- **`--no-opencode-plugin` and `--no-antigravity-hooks` are saved** as `"opencode_plugin": false` and `"antigravity_hooks": false`. Before, a later plain `sync` installed the part that the user left out. `sync --opencode` or `sync --antigravity` removes the line.
- **The install path is recorded once for the clone**, in `.git/moskills-root`, so the Git hooks find the install from each worktree. `.claude/hooks/moskills-root` stays for the host plugins.
- **`.claude/standard/.version`** holds the version of the managed files of a checkout. It can be newer than the version in `.moskills.json` after a local sync.

### Fixed

- **`/moskills-init` text:** it presented the Git hook as an option (`--with-hooks`). The CLI installs it by default; the text, the two project examples and `migrations/README.md` now say so and name `--no-hooks`.

## 0.12.1

### Fixed

- **Commit check: a lockfile no longer fails by accident.** The phrase check of the Git pre-commit hook searched each staged file for a short placeholder word, also inside longer strings. A package hash in `pnpm-lock.yaml` held its letters by chance, and the commit was refused. The check now counts that word only as a whole word. It also skips the phrase check in lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `Cargo.lock` and others). A conflict marker and a secret in a lockfile are still refused. Run `moskills sync` in a project to get the new hook.
- **npm launcher runs `driver` and `version-check`:** the `moskills` command installed from npm refused these two commands. It now runs them, and its help lists them.

## 0.12.0

### Added

- **Native OpenCode V2 adapter:** `moskills init --opencode` (or `sync --opencode`) creates OpenCode command files in `.opencode/commands/`. It also writes an auto-discovered plugin in `.opencode/plugins/moskills/`, project skills in `.agents/skills/`, and the managed `AGENTS.md` block. It implies `--agents` and records a flat `"opencode": true` opt-in in `.moskills.json`, so later plain sync runs keep the assets. It does not edit `opencode.json(c)` or copy skills into `.opencode/skills/`. The plugin reuses the CLI: `context` and `notice` become session system text, `commit-gate` can deny a shell `git commit`, and `visual-flag` marks successful UI edits. The plugin fails open when the CLI is unavailable; the Git pre-commit hook remains the hard gate. `--no-opencode-plugin` keeps commands and skills without the plugin, and `--no-hooks` still skips only the Git hook. `moskills link` now detects `~/.config/opencode` and links skills there. `moskills doctor` names OpenCode in its soft-lock report. Details: `docs/hosts.md`.
- **Driver setting:** `moskills driver [moskills|superpowers|ask]` shows or saves the skill pack that does the work of the stages in a project (`"driver"` in `.moskills.json`). `ask` makes the agent ask the user at each stage. When moskills and superpowers are both installed and the project has no saved driver, the session start tells the agent to ask the user once and save the answer. `moskills sync` keeps the saved value.

### Changed

- **Routing lines:** when superpowers is installed next to moskills, the session start of a project with the standard now says in one plain line which pack does each stage. With the driver `moskills` (the default) the line names the moskills skill of each stage and says not to invoke a superpowers skill for it, unless the user names that skill. The managed block of the project `CLAUDE.md` has a new `Skill routing:` line; `moskills sync` adds it to existing projects. Projects without the standard get nothing.
- **doctor and init report both skill packs:** when superpowers is installed next to moskills, `moskills doctor` and `moskills init` print which packs are installed, the driver of the project, and the two commands the user can run: `moskills driver <moskills|superpowers|ask>` to save a driver, and the new `moskills driver --superpowers-off` to switch superpowers off for this project only (`enabledPlugins` false in `.claude/settings.json`; `--superpowers-on` removes it). `doctor` now fails when the saved driver is `superpowers` or `ask` and superpowers is not installed or is switched off.
- **Commit gate: one run, several commits:** the Git pre-commit hook no longer refuses a commit of some of the changed files of a run whose proof is current. Before, it compared every file of a check with the staged copy, so a changed file left out of the commit looked different from the proof, and only a commit of all the files passed. Now a file in the commit is judged by its staged bytes, and a file left out is judged in the working tree, where the check hashed it. A file that no longer matches the proof still blocks, staged or not.
- **run-state inputs:** `--task` now takes the task name given to `init --tasks`, when one task has that name; before, only the id (`task-1`) worked and the name gave "not found". `init` prints the id of each task. `init --scope` and `scope --files` refuse a folder with a plain message; before, a folder in the scope made `wrap` and `accept` fail with `EISDIR`.
- **Seven skill descriptions name the request:** the descriptions of `/preview`, `/align-intent` and `/modular-build` now start with what the skill does, not with "Use when:", and are shorter than 500 characters. `/preview` names an idea and a request to add a feature that has no agreed design. `/modular-build` names "the implementation plan" and a build "task by task". `/tdd` starts with a verb and names "build it task by task". `/diagnose` names something that worked before and now throws an error. `/gatekeeper` names a request to wrap up, close out or finish a branch. `/learn` names a correction that repeats something said before. These are the requests that went to a superpowers skill or to no skill in the measurement of 2026-11-30 (`docs/evals.md`).
- **Measured after the routing changes:** with moskills and superpowers both installed, in a project with the standard, no superpowers skill ran in 84 runs of the `routing` cases, and moskills ran 38 of 42 (39 of 42 with a global `CLAUDE.md` that names superpowers). In an empty folder moskills went from 18 to 32 of 42 runs, and from 15 to 21 of 42 with that `CLAUDE.md`. Before the changes a superpowers skill ran in 17 and 24 of 42 runs. The new option `--standard` of `evals/env-triggers.cjs` runs `moskills init` in each run folder. Table and limits: `docs/evals.md`.
- **Next step at session start:** when moskills does the stages next to an enabled superpowers, the session start now ends with one `Next step:` line for the saved state: start with `moskills:preview`, start the run, build the next task with `moskills:tdd`, or invoke `moskills:gatekeeper`. `MOSKILLS_LEAD=0` turns off that line and the routing line.
- **Evals with saved state:** `evals/env-triggers.cjs` gets `--moskills`, `--min-pass`, case files (`project/`), earlier turns of one session (`setup-prompts.txt`, with `/compact`) and a `led by:` line. Five `lead` cases are new. Measured with both plugins in a project with the standard and a global `CLAUDE.md` that names superpowers: moskills ran 13 of 15 `lead` runs before the `Next step:` line and 14 of 15 with it, also after a compaction, and no superpowers skill ran (`docs/evals.md`).

## 0.11.0

### Highlights

#### 1. Abuse-case tests in `tdd` (the biggest gain)

- **What it catches:** the holes that actually get exploited are about behavior: User A reading User B's data, a direct API call skipping the form's checks, a reset token that works twice. A scanner can't find these and a code review often misses them. Only a test does.
- **Why it lasts:** a test stays in the suite. If a later AI change breaks the check, the build goes red. A checklist or a prompt is forgotten after one run.
- **Cost:** no new skill and no new tool. It builds on `tdd` + `run-state`, and gatekeeper already blocks when proof is missing. It works in any language.

#### 2. Short security rules in the managed layer

- **What it does:** it stops the hole before the code is written. Without rules, the AI brings back a fixed hole in another file the next day.
- **Cost:** nine short lines. This layer loads in every session, so the rules reach every task.

#### 3. A secret check run by code, not by the agent (pre-commit and `doctor`)

- **Why:** a leaked secret is the one mistake you can't undo. Once it's pushed, the key must be rotated, and cleaning git history is painful. Everything else can be fixed in a later commit.
- **Why code:** a hook runs every time. A prompt runs only when the agent remembers it.
- **Cost:** gitleaks runs when it's installed. If not, a built-in pattern check in Node, so no new dependency.

| Item | Prevents | Detects | Runs on its own | Lasts |
| --- | --- | --- | --- | --- |
| Abuse-case tests | – | ✅ behavior holes | ✅ in CI and gatekeeper | ✅ |
| Managed rules | ✅ | – | ✅ every session | ✅ |
| Secret hook | ✅ irreversible leaks | ✅ | ✅ | ✅ |

#### 4. Release pages written from the changelog

- **What it does:** every pushed version tag gets a GitHub release whose text is the matching `CHANGELOG.md` section, with an install line and a compare link. Before, only 0.9.4 had a release page; 0.10.0 and 0.10.1 had tags and no page.
- **Why it lasts:** the page comes from the changelog, so the two never disagree. The release check refuses a `VERSION` bump without a changelog section, and the standard asks for an entry with each change that matters.
- **Cost:** one command and one workflow, no dependency. Any repository with `## <version>` headings can use them.

### Added

- **Abuse cases in `/tdd`:** when a behavior adds an entry point, data that a user owns, or a single-use token, `/tdd` writes four red tests first: no identity, another user's ID, invalid input sent past the UI, and a single-use token used twice. Each one runs through `run-state wrap`. A case that does not apply is skipped with a reason.
- **Security rules in the standard:** `base.md` has a new `## Security` section with nine rules that name no framework or vendor: secrets, separate environments and smallest permissions, identity and ownership on the server, the user ID from the session, server-side validation, no SQL, shell or HTML from joined strings, generic errors, abuse-case tests, and rotating a pushed key. Projects get it with `moskills sync`.
- **`moskills secret-scan`:** the Git pre-commit guard refuses a commit whose added lines hold a secret. Built-in patterns (private keys, common provider key formats, credentials in a URL, secret values in env files) always run; gitleaks runs too when it is installed. A finding names the file, line and rule, and never prints the full value. `moskills-allow-secret` on a line skips it; `MOSKILLS_NO_SECRET_SCAN=1` skips the check with a warning. Without Node.js the guard warns and does not block.
- **Doctor secret checks:** `moskills doctor` prints `lock secret-scan: hard (git pre-commit, built-in)` or `missing` with the fix. It fails when an env file tracked by git holds a secret value (`.env.example` and placeholders do not count), and warns when `.env` is not ignored.
- **`docs/security.md`:** the three layers, what each one prevents or detects, and what to do when a key was pushed.
- **`moskills release-notes`:** prints the release text for a version from its `CHANGELOG.md` section. Headings move up one level, then an install line (only when npm has that version) and a compare link to the previous tag follow. `--check` exits 1 when the section is missing or empty. `--cut <version>` renames `## Unreleased` to the version and starts a new empty one.
- **`release notes` workflow:** on each `v*` tag, creates the GitHub release with that text, or updates the text when the release exists. Run it by hand to write the page of an older tag. The tag is read from an environment variable, never pasted into the script.
- **Changelog format:** `docs/release-notes.md` gives the groups (Highlights, Added, Changed, Fixed), the three Highlights lines (what it does, why it lasts, cost), the release steps and how to reuse the workflow in another repository.

### Changed

- The secret rule moved from `## Rules` to `## Security` in `base.md`, so the standard states it once.
- **Release check:** a PR that changes `VERSION` now also fails when `CHANGELOG.md` has no section for that version.
- **Standard rule:** `base.md` asks for an entry under `## Unreleased` for each change that matters to users, and a Highlights entry for an important one.
- **The standard keeps its stages:** the moskills skill of each stage now does the work, also when superpowers is installed. A superpowers skill is the helper of a stage only when `.moskills.json` has `"driver": "superpowers"`. Before, the stage table named the superpowers skill first for three stages. The `/preview` description and the session-start reminder no longer tell the agent to let another skill pack run a stage. Measured before this change, with both plugins installed: moskills ran 18 of 42 routing runs (`docs/evals.md`).
- **Profile presets accept 0.11:** the `web-app`, `cli` and `content` presets now ask for `moskills@moskills` `^0.11`.

## 0.10.1

- **README: clear output section:** a new section shows STE80 (three rules and a before/after example) and the output ladder (rungs, triggers and one example request each). It ends with the `ste-lint` command and the skills that run it.
- **Skills lint what they write:** `/preview`, `/handoff`, `/checkpoint` and `/gatekeeper` now write their documents in STE80. When the CLI exists, each one runs `moskills ste-lint --glossary` on its files. The agent fixes the errors in its own lines and leaves the other lines. A lint error does not change the `/gatekeeper` verdict.

## 0.10.0

- **Profile presets accept 0.10:** the `web-app`, `cli` and `content` presets now ask for `moskills@moskills` `^0.10`. With `^0.9`, `moskills doctor` would fail on 0.10.0.
- **README rewrite:** the README follows STE80 and is shorter. It has one Excalidraw diagram (`docs/diagrams/moskills-flow`), a table of what each skill does and what starts it (always on, the agent picks it, you ask), and two scenarios: a new project without a UI and a project with a UI. A test lints the README with the glossary. The eval history moved out; `docs/evals.md` holds it. The npm, plugin and marketplace descriptions now say the same sentence.
- **Evals for 9 more skills:** 18 new trigger cases (a direct and an indirect request each) for `/preview`, `/align-intent`, `/system-map`, `/shared-language`, `/design-system`, `/modular-build`, `/checkpoint`, `/learn` and `/project-dna`. All pass 3/3. The first run found that `/learn` did not fire on "remember this, make it a rule" (0/3) or on a repeated correction (2/3). Its description now names those phrases, and both cases pass 3/3; the handoff and quiet cases still pass.
- **Glossary for S7:** `moskills ste-lint --glossary <file>` reads `shared-language` entries (`Term:` then `Avoid Saying: a, b`) and reports each avoided word as an S7 error with the term to use. The `shared-language` skill now ends with that check. `docs/glossary.md` holds the moskills terms (handoff, subagent, frontend, evolvebook, STE80), and `npm test` fails when a skill or the managed standard uses an avoided word. `base.md` no longer says "hand-off rules" for a helper passing work on.
- **project-dna replay prompts in STE80:** the replay prompt now gives one action per step, in the imperative, in 20 words or fewer, and uses the project's shared-language terms. The skill says to check the entry with `moskills ste-lint --glossary .claude/STATE.md .claude/PROJECT-DNA.md`.
- **`/playground` skill:** builds one throwaway HTML page with sliders, toggles and selects, so the user can change values and see the result (rung 3 of the output ladder). One static file under `.moskills/scratch/`, no build and no network; pages older than 7 days are deleted at the next write. `moskills init` and `sync` add `.moskills/scratch/` to `.gitignore`. Design work and app screens stay with `/preview`.
- **Plugin profiles:** a project names a preset (`web-app`, `cli`, `content`) in `.moskills.json`. The `plugins` field adds a plugin or changes its range, and `remove` drops one. `moskills doctor` checks the installed Claude Code plugins against the profile. It fails on a missing plugin, an extra plugin, a version outside its range, or an unknown preset. A version that is not semver (a git SHA) gives a warning. A project without a profile gets a proposed preset. `moskills sync` keeps the profile fields and writes `enabledPlugins` into `.claude/settings.json`. Before, sync rewrote `.moskills.json` and would drop them. Ranges: `1.2.3`, `~1.2.3`, `^1.2.3`, `*`. Until the plugin split, each preset lists only `moskills@moskills`. Details: `docs/profiles.md`.
- **Version check:** `moskills version-check` prints the local `VERSION`, the `VERSION` on origin's default branch (after `git fetch`), how many commits the checkout is behind, and the latest tag. It never fails. `--hook` prints SessionStart JSON; this repo's `.claude/settings.json` runs it at session start. `--release <x.y.z>` also reads `npm view <package> version` and exits 1 when the version is not higher than the published one, the tag exists on origin, the checkout is behind, or git or npm cannot be reached. The new `release check` workflow runs it on every PR that changes `VERSION`. Before, a plan named 0.10.0 from a local checkout at 0.9.3 while npm and origin were at 0.9.4.
- **Standard rule:** `base.md` now says to read the published version and remote tags before a plan names a release version.
- **Writing standard (STE80):** `base.md` has a new "Writing (STE80)" section: rules S1 to S8 from Simplified Technical English (20 words per procedural sentence, 25 per descriptive sentence, 6 sentences per paragraph, one action per instruction, imperative, active voice, one term per concept, no dropped words) and the output ladder (text by default; a Mermaid diagram, a static HTML page or an animation only for a named trigger, and the lower rung when two apply). It applies to skill steps, the standard and documents for a reader, not to frontmatter descriptions, rationale, chat replies, non-English text or code. `docs/ste80.md` gives the scope and the reasons. Projects get the section with `moskills sync`.
- **STE80 lint:** `moskills ste-lint [--warn] [--avoid <term>=<use>] <file|dir>...` checks Markdown against the countable STE80 rules. Errors: a numbered step over 20 words (S1), any other sentence over 25 words (S2), an avoided term (S7). Warnings: a paragraph over 6 sentences (S3), two actions in one step (S4), a step that is not an imperative (S5), passive voice (S6). It skips frontmatter, code blocks, tables, quotes, headings, comments and Why/Rationale sections, and counts a code span, link or URL as one word. Errors exit 1 unless `--warn`. Zero dependencies; runs from the npm launcher without a shell.
- **Skills follow STE80:** the 17 skills and the managed standard went from 47 lint errors to 0. Long steps are split into short sentences or sub-items; frontmatter descriptions and the phrases that tests pin did not change. `npm test` now fails on any STE80 error in a `SKILL.md` or the managed standard. The lint also ends a sentence at `?"` or `.)` and counts a code span that wraps across lines as one word.

## 0.9.4

Patch on 0.9.3. Published to npm on 2026-11-23 (`npm install -g moskills@0.9.4`). Run `moskills sync` in a project to update its managed files.

- **Per-task scope:** `run-state scope --task <id> --files <a.js,b.js>` gives one task its own files. A check wrapped for that task hashes only those, so editing another task's file no longer makes its proof stale. Before, every task used the whole run's scope (live test 6). Setting scope on a finished task reopens it, and a file new to the run joins the run scope and sends an accepted result back to pending.
- **tdd fires when code is about to be written:** its description now names building, adding, implementing and changing code, "build it" after an approved plan, and says to use it even when the user never mentions tests. Two new trigger cases (`tdd-feature`, `tdd-build-it`) fired 0 of 6 runs against the old description; the full suite of 20 cases now passes 60 of 60 runs on Opus 5.5 ($5.74).
- **`--help` after a command prints help:** `run-state init --help` (or `-h`, after any command) prints the help and changes nothing. Before, it created an empty run named `default` and refreshed `.claude/STATE.md` (live test 6).
- **Bypass is recorded:** when `MOSKILLS_NO_COMMIT_GATE=1` lets a commit through without current proof, the git pre-commit hook still records a `COMMIT_GATE_BYPASSED` event in the run, prints what was skipped, and sends an accepted result back to pending. The commit is never blocked. Before, live test 6 committed a stale file with the bypass, restored the proven bytes in the working tree, and `run-state done` passed while the commit carried unproven code.
- **README:** a demo GIF of a real session (proof recorded, code edited, `done` refuses, `git commit` refused), recorded with vhs from `docs/demo/moskills-demo.tape`; a CI badge, an npm badge and the trigger eval results, detailed in `docs/evals.md`. Docs no longer say npm ships 0.8.1.
- **gatekeeper stays quiet on questions about done:** its description now ends with "Not for questions about what done means or how moskills works; answer those directly." Before, "In moskills, what does the word done mean for a run?" fired gatekeeper in 2 of 3 runs. After, on Opus 5.5: 0 of 3, and the 4 gatekeeper trigger cases still fire 12 of 12 ($1.26).
- **Trigger evals:** `evals/triggers/` holds 18 `claude plugin eval` cases for gatekeeper, handoff and diagnose: 3 direct and 1 indirect request per skill, 3 requests (typo fix, plain questions) that must trigger no skill, and 3 requests aimed at a neighbouring skill that must not trigger it (tag `harder` for the indirect and neighbour cases). Draft rules MSK-020 to MSK-023 in `docs/rules.md` set the pass rate. Run: `claude plugin eval . --tag triggers --ablation none --runs 3 --max-cost-usd 6`. On Opus 5.5 (Claude Code 2.1.326): 52 of 54 runs passed for $4.23. "What does done mean for a run?" fired gatekeeper in 2 of 3 runs. Evals load no `CLAUDE.md`, so this measures the skill descriptions alone.
- **Commit gate checks what is staged:** the git pre-commit check now judges proof against the staged content (`git show :path`), not the working tree. Staging a stale version and restoring the proven file on disk no longer slips through; a proven version staged next to an unstaged edit commits.
- **Doctor lock report:** `moskills doctor` prints one `lock` line per gate: `commit-proof` (hard when the git pre-commit hook can run the proof check, soft when only the Claude Code hook guards commits), `ci-proof` (hard when a workflow runs `run-state done`) and `visual-flag` (soft with the plugin hook). Each non-hard line names its fix. Doctor fails when runs exist but a plain git commit is not checked for proof.
- **evolvebook descriptions lead with what they do:** the evolvebook skill description now says what it does before "Use when", and books created from now on get a description that starts with what the book runs and ends with "even if the user does not say <name>". Two new trigger cases (`evolvebook-indirect`, `evolvebook-new`) cover it.

## 0.9.3

Patch on 0.9.2. Published to npm on 2026-11-19 from commit b049c01 (`npm install -g moskills@0.9.3`); the changes under Unreleased are not in it.

- **Proof brief:** `run-state resume`, `run-state done`, and `run-state status` each print one proof brief (scope, goal, every check, rules, visual proof, acceptance, and the re-run command). gatekeeper starts from `run-state done` and handoff from `run-state resume`. A check is re-run only when that brief marks it stale, failing, or missing. Current proof is not re-run, and the skills do not open run files or evidence JSON. The 0.9.2 triggering descriptions are unchanged.
- **Portable proof:** recorded working directories and proof paths are relative to the project root. Older records that stored an absolute path still count when the file hashes match, and that read rewrites them to relative paths. A copied or moved project with unchanged files keeps current proof.

## 0.9.2

Patch on 0.9.1. Not yet published to npm. The Claude Code plugin picks it up from `main` only because this version changed.

- **Skill triggering:** the `gatekeeper` and `handoff` descriptions say what the skill does and when to use it, in third person, and name the phrases "Is the module done?", "is X done?", "can we ship?", "resume", "pick up where we left off", and "continue from last session". The managed standard and the plan reminder send those phrases to the skill. Answering them from the Run proof block or from `run-state resume` alone is no longer the path.
- **STATE.md run stays put:** the Run proof block follows the active run recorded by `run-state init` and `run-state resume`, and the newest run only when none is recorded. `status --id`, the per-prompt context hook, and a newer other run no longer retarget it, so a prompt does not rewrite the tracked file.

## 0.9.1

Patch on 0.9.0. Not yet published to npm. The Claude Code plugin picks it up from `main` only because this version changed.

- **Commit gate:** a staged file in a task's scope is `missing` when none of that task's checks recorded it, even if another check for the same task already passed. Both the git hook and the Claude hook refuse it.
- **`run-state status`:** prints the same live proof view as the Run proof block (`stale` after a proven file is edited, not the stored `finished`) and rewrites that block. It still does not write `run.json`.
- **STATE.md stays quiet and tracked:** the generated block has no clock, and a refresh that does not change the text does not write the file. `.claude/STATE.md` stays in git. It holds the project's notes, so it is not gitignored and the commit gate does not skip or refuse it.

## 0.9.0

Changes since 0.8.2. Not yet published to npm (npm has 0.8.1); the Claude Code plugin picks it up from `main`.

**Breaking:** `/memorize` is removed; use `/learn`. `moskills sync` deletes the old copy unless you edited it.

**Breaking:** the legacy `setupskill.sh` installer and its duplicate `templates/claude/STATE.md` and `CLAUDE.md` are removed; use `moskills init`. Moving an old project over: `migrations/README.md`.

- **Shorter README:** the README now says what moskills does (a with/without table), how a task flows through its gates, and how to install in three lines. The full install, update, evolvebook setup, file list and uninstall guide moved to `docs/install.md`.
- **Stale plugin source warning:** when the `moskills` marketplace in Claude Code points anywhere other than GitHub (often a local worktree left behind), the session-start notice, `/moskills-doctor` (`plugin-autoupdate --check`) and setup now say so and give the three commands to switch back. Before, setup's `marketplace add` failed silently because the name was taken. `MOSKILLS_LOCAL_PLUGIN=1` silences it for intentional local development.
- **Product reference and rules:** `moskills init` seeds `docs/prd.md` (one page: problem, users, measurable goals, non-goals, change log) and `docs/rules.md` (one business rule per row: EARS-style sentence, measurable expectation, proof check, state). `/preview` fills them by size, the builder check flags unmeasurable rules, align-intent starts runs with `--rules`, gatekeeper reports per rule, and the stage table says when to update them.
- **Rules in run-state:** `run-state init --rules BR-001,BR-002` declares the business rules a run must prove and `run-state link --task <id> --rules <ids>` ties them to tasks. `run-state done` refuses while a declared rule is missing from `docs/rules.md`, still draft, retired, or proven by no task; `run-state rules` shows each rule's proof status across runs and rewrites the generated block in `docs/rules.md`. Runs that name no rules behave as before.
- **Visual gate:** `moskills run-state require-visual` marks a task as changing the UI; `run-state done` then refuses until a `visual-<task>` proof (for example a screenshot recorded with `ingest-evidence`) covers those files, or the user accepts after them. With the Claude Code plugin, a PostToolUse hook flags the current task whenever the agent edits a UI file; `MOSKILLS_NO_VISUAL_GATE=1` turns it off.
- **Commit gate:** the Git pre-commit hook refuses a commit when a run-state task covering the staged files has missing, failed, or stale proof, and names the task, the file, and the `run-state wrap` command. The Claude Code PreToolUse hook prints deny JSON and exits 2, including when its input cannot be read. `MOSKILLS_NO_COMMIT_GATE=1` turns the proof check off. `moskills commit-gate` and `moskills visual-flag` are real npm commands.
- **Commit gate follow-up:** a staged in-scope file with no recorded proof blocks the commit (missing). The Claude hook judges the files that commit would include — staged paths, plus tracked edits for `git commit -a`/`-am`, including a commit wrapped in `bash -c` or `sh -c` — so an unrelated unstaged edit does not deny it. The deny text says the git pre-commit hook enforces the same rule and names the `run-state wrap` command. Path matching is the exact repo-relative path. `init` gitignores `.moskills/runs/`. The per-commit warning about a missing `.claude/STATE.md` checkpoint is gone.
- **One proof story:** the Run proof block in `.claude/STATE.md` is rewritten from the same live file hashes as `run-state rules` and `moskills context`, including after `rules`, `done`, `context`, and `status`. Editing a proven file makes the block say stale without `resume`. A failing re-wrap is `failing` in the block, in `rules`, and in `run.json`. Reading the run still does not rewrite `run.json`.
- **Pre-commit guard on by default:** `moskills init` installs the Git pre-commit guard in Git repositories without `--with-hooks`; pass `--no-hooks` to skip it.
- **`/preview` builder check:** `/preview` now sizes the work first (quick task, small change, project), asks one question per message and plays its understanding back, and has an independent subagent read the spec as the builder before the user approves it (`preview/builder-check.md`). Its description triggers for new features, apps and projects, and yields to another brainstorming skill that is already running.
- **Session start reminders:** the plan reminder now runs at every session start (startup, resume, clear, compact), not only after compaction. When `.claude/STATE.md` and `tasks/todo.md` are still empty it adds one line asking the agent to record scope and plan there, even when another skill pack drives planning; when notes exist but no run does, it gives the exact `run-state init` command. Per-prompt reminders stay silent for empty notes.
- **Stages and gates:** the standard now controls the flow when another skill pack (such as superpowers) is installed. A stage table in `base.md` names the helper skill, the moskills fallback and the gate at each stage boundary; helpers hand control back to the table, and their ledgers never replace `.claude/STATE.md`. The session protocol runs long commands in the background and proposes a commit as soon as a task has proof.
- Panel host shell: card titles at 1.25rem (they were smaller than body text); on phones the zones stack Today, then Actions, then Work; `<details data-keep="id">` sections keep their open/closed state across panel refreshes.
- Panel host shell: `button.secondary` (quiet outline), `button.small` (compact row action) and `.sr-only` classes for panels, so panels stop repeating inline styles.
- **Review loop:** `moskills run-state auto-review` runs a challenger check command and records the verdict against the task's review budget (#27).
- **Live dashboard:** `GET /api/stream` pushes run changes to the dashboard over Server-Sent Events (#28).
- **Command evidence wrapper:** `moskills run-state wrap -- <command>` streams output and records it as evidence (#29).
- **Dependency graph:** `lib/dep-graph.cjs` scans CommonJS and ESM imports without dependencies (#30).
- **Impact analysis:** `moskills run-state impact --files <f>` reports tasks and checks affected by a change, including through imports (#31).
- **Dashboard diff tab:** `GET /api/diff` shows the Git diff and its impact tree (#32).
- **Task leases:** `lease`, `heartbeat`, and `release` give one agent a time-bounded hold on a task (#33).
- **Parallel claiming:** `next-tasks` lists every ready task; `claim-task` claims one under the run lock (#34).
- **External evidence:** `ingest-evidence` records CI or test results produced elsewhere; `GET /api/agents` shows leases on the dashboard (#35).
- **Removed `/memorize`:** it overlapped with `/learn` and depended on the external Claude-Mem plugin. `/learn` now also captures personal preferences (`Scope: personal`, promoted to `~/.claude/CLAUDE.md`).
- **Retired files are cleaned up:** `moskills sync` removes managed files a newer version no longer ships when they are unedited (edited ones are kept with a warning); `moskills link` removes its own links whose skill no longer exists.
- **Skill overlap cleanup:** `/handoff` writes a checkpoint entry in `.claude/STATE.md` instead of a separate file; `/align-intent` writes to `Current run`; `/checkpoint` defers gate results to `/gatekeeper`.
- **Skills drive the run-state engine:** a Run state section in the standard makes the run the source of truth for task and gate status when one exists. `/align-intent` starts a run, `/gatekeeper` records checks through `run-state wrap --auto-complete` and the human gate through `accept` (only after the user explicitly approves), `/checkpoint` and `/handoff` read `run-state resume`, and the session protocol resumes the run first.
- **Run lines in the plan reminder:** `moskills context` adds the active run, its progress, and the exact `Record proof` command for the current install (`lib/run-summary.cjs`, read-only).
- **Run proof block in STATE.md:** every run-state command that changes the run (including a failed check) rewrites a marked block in `.claude/STATE.md` with each task's status and proof; `run-state notes` does it on demand (`--print` to view). The five-line status ignores it.
- **Live stale proof:** the plan reminder checks finished tasks' proof against current file hashes without writing the run, and names tasks held by another agent.
- **Doctor:** reports whether run-state is ready (Node.js found) and how many runs the project has.
- **Guides:** quick start and the A–Z walkthrough now test the run (proof per layer, stale proof after an edit, acceptance that resets when scope files change).
- **Fixed:** in npm installs, `moskills dashboard` and `moskills context` were rejected as unknown commands.
- **Status shows the run:** `moskills status` adds the active run's progress after the five note lines.
- **Safer init:** `moskills run-state init` refuses to overwrite an existing run unless `--force` is passed.
- **Plan reminder:** new `moskills context` command; the plugin's `UserPromptSubmit` hook and a `SessionStart` hook on compaction add the five saved-note lines to Claude's context. Silent when nothing is recorded; `MOSKILLS_NO_CONTEXT=1` turns it off.
- **Native Windows (npm install):** the launcher finds Git for Windows' `sh` (or `MOSKILLS_SH`) instead of refusing; `run-state`, `design` and `dashboard` run on Node with no shell, and check commands fall back to `cmd.exe` when there is no `sh`. CI gains a Windows job (Node 18 and 24).
- **`/design-system`:** one `design.md` (tokens, app shell, components, screens) that `/preview` reads and writes. New `moskills design init|check|css`: check verifies color values, WCAG contrast pairs in light and dark, and that screens only use declared components; css exports tokens as CSS variables (light, dark media query, `data-theme` override).
- **`/modular-build`:** build an app one module at a time. Each module is one run; `run-state init --after <previous>` refuses to start a module until the previous one is done; new `run-state done` (exit 0 only with current proof for every task and acceptance still holding) and `run-state list`.
- **Findings:** `.claude/STATE.md` template gains a `## Findings` section for research notes, with a session-protocol rule for when to write there.
- Add the **panel host**: `moskills dashboard` serves a local dashboard made of plug-in panels (`panel.json` + `render(ctx)` module, optional JSON actions). Zero dependencies, four zones, light/dark, per-panel refresh, broken panels isolated. Core panel: Runs. Guide: `docs/panel-host.md`.
- **Security fix** for `moskills run-state dashboard`: listens on `127.0.0.1` only (was all interfaces), refuses foreign `Host` headers (DNS rebinding), no wildcard CORS, and `POST /api/accept` requires a local origin and a JSON body. Shared guard: `lib/local-http-guard.cjs`.
- **Docs:** add `docs/roadmap.md`; refresh README, command reference, architecture roadmap, and the run-state milestone note.

Hashes detect changes to checked files; they are not signatures. Leases coordinate agents sharing one filesystem.

## 0.8.2

- Implement the **Verifiable Run-State & Evidence Engine** (`lib/run-state.cjs` & `moskills run-state`):
  - Atomic state writes (`run.json`) and append-only event streams (`events.ndjson`) under `.moskills/runs/<runId>/`.
  - Local command execution capturing exit codes, stdout/stderr, runtime duration, working directory, and cryptographic SHA-256 hashes of checked source files.
  - Strict evidence gating: reject unsupported completion when required checks are missing, failed, or stale.
  - Automatic staleness invalidation: modifying checked source files automatically flags evidence as stale and reopens tasks.
  - Safe resume with task dependency DAG resolution and file locking (`run.lock`) preventing concurrent coordinator clobbering.
  - Human acceptance binding: ties signoff cryptographically to reviewed scope file hashes and reopens acceptance if scoped files change.
- **Track A (Bounded Review Budget & Challenger Gate)**:
  - Formalize the Builder/Challenger review loop with configurable `reviewBudget` (default 2 passes).
  - Record structured challenger reviews under `.moskills/runs/<runId>/evidence/review-*.json`.
  - Escalate to the human gate with `blocked_review_exhausted` when budget is depleted.
- **Track C (Interactive Run-State Dashboard)**:
  - Launch a local web dashboard (`moskills run-state dashboard`) with zero external CDN dependencies.
  - Interactive tabs for Brief, Task DAG Progress, Evidence Inspector, Challenger Reviews, and one-click Human Acceptance signoff.
- Add five-line advisory project status (`moskills status`) from saved project notes (`.claude/STATE.md` and `tasks/todo.md`).
- Add pragmatic community tutorial (`docs/quick-start.md`) and verified quote-builder reference demo with 28 passing tests.

## 0.8.1

- Invoke preview companion helpers with Bash so documented launch and stop commands work when the system `sh` is a POSIX shell such as dash. Declare Bash as a preview requirement.
- Keep project preview content when projects live under `/tmp`; remove only generated default sessions directly under `/tmp` or its macOS `/private/tmp` alias.
- Verify the packed preview's documented commands through a POSIX caller, including stale PID cleanup, real server launch, HTTP health, shutdown, and retained project previews.

Release verification workflow:

```mermaid
flowchart LR
    V[Verified source] --> C[Pack checks]
    C --> P[Publish package]
    P --> R[Verify registry package]
```

## 0.8.0

- Add dependency-free npm packaging with a Node launcher for durable project setup, concise output, and optional verbose diagnostics. Registry publication is a separate step.
- Route ordinary requests to portable skills, scoped native delegation, bounded review, and evidence gates while preserving user validation for commits, pushes, and merges.
- Preserve managed edits and agent opt-in during repeated init; detect missing checksum inventory and assets; refuse malformed marker blocks before writes; keep foreign skill and launcher links.
- Keep npm-owned lifecycle operations under npm and provide npm update/sync notice guidance.
- Include upstream evolvebook commands, book templates, public diagrams, and Claude plugin update helpers in packed installations.
- Verify packed global installs, offline npx, cache removal, dynamically newer upgrades, uninstall, project-only evolvebook setup/repeat/link/export, and read-only plugin settings checks. Add Linux/macOS CI configuration.

## 0.7.1

- Automatic plugin updates, so a project never gets synced to an old plugin:
  - The session-start notice also says when a newer moskills is on GitHub
    (checked at most once a day, cached, silent offline;
    `MOSKILLS_NO_UPDATE_CHECK=1` turns it off), with the exact update commands.
  - `moskills plugin-autoupdate [--check]` turns on Claude Code auto-update
    for the moskills marketplace (`extraKnownMarketplaces.moskills.autoUpdate`
    in `~/.claude/settings.json`), keeping every other setting and never
    rewriting a settings file it cannot parse.
  - `moskills setup` (and the one-line install) turns it on when it installs
    or finds the Claude Code plugin; `/moskills-doctor` and `/moskills-sync`
    check it and offer to turn it on.

## 0.7.0

- **Evolvebooks**: a guide for one kind of job (an article, a landing page, a
  NestJS module) that remembers what good looks like, what we already made and
  what went wrong, so every run is better than the last.
  - `/evolvebook` skill, which is also its own slash command (no separate
    command file, so Claude Code always loads the full skill): `setup`,
    `new <job>`, `use <job>`, `list`, `link`, `export <job>`. Growing needs no
    command ("add this as a good example", "never do X again").
  - A book is plain markdown: Brief, Examples, Choices, Never list, Check,
    Done list, Mistakes list, Toolbox, plus a `SKILL.md` any agent can follow.
  - Helper script (`evolvebook.sh`) for everything that must be the same every
    time: home lookup (`EVOLVEBOOKS_HOME` > `.evolvebooks.json` > user config
    > `~/.evolvebooks`), index, repeat check, Done rows, Examples, Never-list
    rules and Mistakes in their exact format (a repeated Mistake raises
    `Seen`), promotion proposals
    (Mistake seen 2 times -> Never list, step in 3 runs -> Toolbox), secret
    scan, links into agents, one-file export, session-start line.
  - Homes: default folder, an Obsidian vault folder (the rest of the vault
    stays off-limits), any folder, or project-only (`.evolvebooks/`).
  - Diagrams: `docs/evolvebook.md` (anatomy, and the run mapped onto the
    moskills flow).
- `docs/diagrams/`: every diagram as Mermaid source, SVG and PNG (moskills
  workflow, evolvebook anatomy, evolvebook lifecycle), a render script, and
  a README quick tour.
- `moskills evolvebook <command>` runs the helper from a terminal.
- `moskills setup` (and so the one-line install) also sets up the evolvebooks
  home and, when Claude Code is installed, the moskills plugin there.
- `moskills doctor` and `moskills status` show the evolvebooks home (never
  fails the drift check); `moskills init` says when it is not configured.
- `gatekeeper` reports a `Human Check:` line and runs an active book's
  `check.md`; `learn` writes to the active book's Mistakes list and proposes
  the Never list at `Seen: 2`; `preview` and `align-intent` accept "you
  decide" and label the answers `Self-authored under delegation`.
- Managed `base.md`: `/evolvebook` command, lifecycle step, home-scope rule.
- Tests: the daily-update setup test no longer fails on Linux (it checks the
  cron hint there, the LaunchAgent on macOS); `assert_contains` accepts
  patterns that start with a dash.

## 0.6.5

- Fix: the pre-commit guard blocked the first commit after `init --with-hooks`
  (or after a `sync` that rewrote the hook) because it matched its own list of
  blocked phrases. The placeholder check now skips moskills-owned files (listed
  in `.claude/standard/.manifest.sum`, already verified by `doctor`); the
  conflict-marker check still covers every file.

## 0.6.4

- One-line install for Antigravity, Codex and other agents, no clone to manage:
  `curl -fsSL https://raw.githubusercontent.com/Mouad1/moskills/main/install.sh | sh`.
  Uses git when available (enables daily updates), otherwise a download.
  Re-running it updates in place.
- `moskills setup [--yes]`: guided first run with up to three yes/no questions
  (link agents, back up and replace old copies, daily updates). Safe to repeat.
- `moskills status`: version, install folder, linked agents, command on PATH,
  daily update and last run.
- `moskills uninstall [--yes]`: removes links, the daily update and the
  standalone install; never deletes a development clone.
- `moskills init` suggests `--agents` when the project has `AGENTS.md` or
  another agent is installed; `/moskills-init` offers it too.
- `self-update` ignores untracked files, so the install marker never blocks it.
- Docs: README "Install" now starts with a route picker (Claude Code plugin vs
  one-line install); command reference lists every terminal command.

## 0.6.3

- Multi-agent support: moskills now works in Antigravity, Codex, and other
  agents that read `SKILL.md` folders and `AGENTS.md`, without Claude Code.
  - `moskills link [--replace]` links the skills into every detected agent
    (`~/.gemini/config/skills`, `~/.agents/skills`) and installs the
    `~/.local/bin/moskills` launcher. Existing real folders are kept unless
    `--replace`, which backs them up to `~/.moskills-backups/`.
  - `moskills unlink` removes only the links it created.
  - `init`/`sync --agents` adds `.agents/skills/` and a managed `AGENTS.md`
    block to a project; remembered in `.moskills.json`, checked by `doctor`.
  - `moskills self-update` pulls a standalone install (clean `main` only) and
    re-links; `moskills schedule-update` runs it daily on macOS.
- Fix: `sync` no longer aborts silently when a managed file was deleted.

## 0.6.2

- New `moskills notice` command: prints one line when a project's
  `.moskills.json` version differs from the plugin (older: run
  `/moskills-sync`; newer: update the plugin). Silent otherwise, read-only,
  always exits 0. `--hook` emits Claude Code SessionStart JSON.
- Plugin now ships `hooks/hooks.json`: at session start, Claude Code shows the
  notice automatically in any project that carries the standard.
- README "Updating" documents the automatic flow (GitHub marketplace with
  auto-update + session-start notice) and local development with
  `claude --plugin-dir`.

## 0.6.1

- `moskills sync` now also ensures the `.claude/settings.local.json`
  `.gitignore` entry (previously init-only), so projects installed before
  0.6.0 pick it up on upgrade. Idempotent; skipped outside git repos.

## 0.6.0

- New managed template `delegation.md`: strict three-tier delegation model
  (Fable 5 Orchestrator / Opus Reasoner / Sonnet Executor) with the mandatory
  Findings & Decision rule — subagents stop and report, never improvise; every
  dispatch prompt must carry the stop-and-report instruction. `base.md`'s
  Delegation Tiers section now points to it.
- `CLAUDE.md` marker block is generated dynamically from `templates/managed/*.md`
  — adding a managed file no longer requires CLI changes; `sync` rewrites the
  block so existing projects pick up new imports.
- `moskills init` adds `.claude/settings.local.json` to the project `.gitignore`
  (created if missing, appended idempotently, skipped outside git repos).
- `moskills init --with-hooks` installs the Git pre-commit wrapper (previously
  legacy-script-only); existing hooks are never overwritten.
- Plugin is now the only supported distribution channel; `setupskill.sh` copy
  script documented as deprecated/legacy. Version-consistency test guards
  `VERSION` == `plugin.json` == `marketplace.json` == CHANGELOG entry.
- README rewritten plugin-first: install/update flows, installed-files layout
  (`.claude/standard/`, `.moskills.json`, root `CLAUDE.md` marker block),
  repo map, and uninstall steps now match the v0.5+ managed-layer model.

## 0.5.0

- **New `moskills` CLI** (`init` / `sync` / `doctor` / `version`) replacing raw
  template copying with a versioned, upgradeable standard:
  - Managed layer (`.claude/standard/`, `.claude/commands/`, `.claude/skills/`,
    `agent-guard.sh`) owned by moskills, tracked via sha256 checksums in
    `.claude/standard/.manifest.sum`, overwritten on `sync`.
  - Project layer (root `CLAUDE.md`, `.claude/STATE.md`, `tasks/todo.md`,
    `tasks/lessons.md`, `settings.local.json`) seeded once, never overwritten.
  - `.moskills.json` manifest per repo records installed standard version.
  - Root `CLAUDE.md` links the standard via an `@`-import marker block;
    existing CLAUDE.md files get the block appended, content untouched.
  - `doctor` reports drift (outdated version, hand-edited managed files,
    missing project files); exit 1 on drift. `--all <root>` runs across repos.
  - `sync` keeps hand-edited managed files (warn) unless `--force`;
    `migrations/` scripts run automatically across major versions.
- New managed templates: `base.md` (router + delegation tiers + universal rules
  promoted from portfolio lessons) and `session-protocol.md` (start/end rituals,
  parking protocol). Compact `STATE.md`/`tasks` seeds.
- `VERSION` file introduced; semver policy documented in `migrations/README.md`.
- `setupskill.sh` remains for legacy installs; `moskills init` is now canonical.
- **Plugin meta-commands** (`commands/`, plugin-only, never copied into repos):
  `/moskills-init`, `/moskills-sync`, `/moskills-doctor` run the bundled CLI via
  `${CLAUDE_PLUGIN_ROOT}` — so a plain `/plugin install` delivers the full
  standard with no cloning: install plugin, then `/moskills-init` in any project.

## 0.4.0

- Added `preview` skill and `/preview` slash command.
  Turns a vague idea into a written spec before any code is written.
  Includes a Visual Companion local server (bundled scripts, no external plugin)
  that auto-starts for frontend projects (Angular, React, Vue) and renders
  browser-based mockups during the design dialogue.
  Session resume: if a previous server is alive, it is resumed instead of
  starting fresh. Spec is saved to `docs/specs/YYYY-MM-DD-<topic>.md` and
  committed. After user approval the skill hands off to `/align-intent`.
  Lifecycle updated: New Feature → /preview → /align-intent → /system-map →
  Coding Phase → /gatekeeper → Done.

## 0.3.0

- Added `project-dna` skill and `/project-dna` slash command.
  Tracks every significant implementation decision, configuration, and action
  taken during a co-development session so the exact same work can be
  reproduced in one shot by a fresh agent.
  Each entry follows a structured format: context → decisions → validations →
  steps → configs → outputs → Replay Prompt.
  Triggers manually (`track this`, `DNA this`) and automatically before
  `git commit` or `git push`.

## 0.2.0

- Added Claude Code plugin support via `.claude-plugin/plugin.json` and
  `.claude-plugin/marketplace.json`. moskills can now be installed in one line
  and updated centrally: `/plugin marketplace add Mouad1/moskills` then
  `/plugin install moskills@moskills`.
- Commands are now distinct manual triggers; full procedures live only in
  skills, removing the command/skill duplication in the slash menu.
- Standardized skill descriptions to `Use when:` triggers so skills
  auto-invoke based on the request.
- Removed empty `caveman/` and `claude-mem/` skill directories.(postponed)

## 0.1.0

- Added shell installer for copying workflow templates into target projects.
- Added core workflows: `/align-intent`, `/shared-language`, `/system-map`, `/tdd`, `/diagnose`, `/checkpoint`, `/gatekeeper`, `/compress-input`, `/memorize`, and `/handoff`.
- Added optional Git hook guardrails through `--with-hooks`.
