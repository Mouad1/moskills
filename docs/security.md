# Security baseline

moskills adds five layers against the holes that AI-written code and untrusted repositories introduce most often. These are secrets in the repository, entry points without server checks, input that becomes a command, prompt injection in project notes, and poisoned skill files. Each layer works without the agent having to remember a checklist.

```mermaid
flowchart LR
  R["Security rules<br/>(base.md, every session)"] -->|prevents| W[Code the agent writes]
  W --> T["Abuse-case tests<br/>(/tdd, run-state wrap)"]
  T -->|detects behavior holes| G[gatekeeper and CI]
  W --> S["Secret check<br/>(git pre-commit)"]
  S -->|refuses the commit| C[git history stays clean]
  N["Project notes<br/>(STATE.md, run goal)"] --> F["SHA-256 trust fence<br/>(context --fenced / --event)"]
  F -->|marks data, not orders| A[Agent context]
  K["Shipped skills & docs"] --> L["Skill & CLI-doc lint<br/>(lib/skill-lint.cjs)"]
  L -->|blocks unsafe text| G
```

Labels: the rules stop a hole before the code exists. The abuse-case tests catch what the running code allows. The secret check refuses a commit that adds a key, because a pushed key must be rotated. The trust fence separates untrusted project data from trusted CLI directives. The skill lint blocks hidden control characters, bypass switches, and injection phrases in skills.

| Layer | Prevents | Detects | Runs on its own | Lasts |
| --- | --- | --- | --- | --- |
| Abuse-case tests | – | behavior holes | in CI and gatekeeper | yes |
| Security rules | yes | – | every session | yes |
| Secret check | irreversible leaks | yes | every commit | yes |
| Context trust fence | prompt injection from notes | – | Claude, OpenCode, Antigravity hooks | yes |
| Skill & CLI-doc lint | poisoned skills and doc drift | yes | in CI (`npm test`) | yes |

## 1. Security rules (managed standard)

The `## Security` section of `templates/managed/base.md` holds nine short rules. They name no framework or vendor, so they hold for every stack. Projects get them with `moskills sync`.

- Secrets stay out of source code, client bundles, URLs, command arguments, logs and chat.
- Every entry point checks identity and ownership on the server and denies access by default.
- Input is validated where it enters the system. SQL, shell commands and HTML are never built from joined strings.

## 2. Abuse-case tests (`/tdd`)

A scanner reads code. Only a test shows what the running code allows. When a behavior adds an entry point, data that a user owns, or a single-use token, `/tdd` writes these red tests before the code:

1. Call the entry point without identity: refused, no data.
2. Call it as user A with the ID of a resource of user B: not found or forbidden.
3. Send invalid input straight to the entry point, past the UI: refused with a generic error.
4. Use a single-use token or action twice: the second use fails.

The tests run through `run-state wrap`, so their proof goes stale when the code changes. They stay in the suite, and a later change that breaks one fails the build.

## 3. Secret check (`moskills secret-scan`)

The Git pre-commit guard (`agent-guard.sh`, run from the moskills install) runs `secret-scan --staged` on the lines that the commit adds. It runs in every worktree of the clone that has `.moskills.json`.

- Built-in patterns always run. They find private keys and the key formats of the big providers (cloud, git hosts, payments, AI APIs).
- They also find credentials in a URL and secret values in env files.
- gitleaks runs too when it is installed. `MOSKILLS_SECRET_SCANNER=builtin` turns it off.
- A finding shows the file, the line, the rule and the first four characters. The full value is never printed.
- Placeholders (`changeme`, `${VAR}`, `<token>`, `your-key`) and `.env.example` files do not count.
- A false positive: add `moskills-allow-secret` (or `gitleaks:allow`) in a comment on that line.
- `MOSKILLS_NO_SECRET_SCAN=1` skips the check for one commit and prints a warning.
- Without Node.js, the guard warns and lets the commit through. `moskills doctor` then reports the lock as `missing`.

`moskills doctor` prints `lock secret-scan: hard (git pre-commit, built-in)` when the guard runs, or `missing` with the fix. It fails when an env file tracked by git holds a secret value, and warns when `.env` is not ignored.

When the check finds a key that was already pushed, rotate the key first. Deleting it from git history does not revoke it.

## 4. Context trust fence (`lib/trust-fence.cjs`)

A cloned repository can carry hostile text inside `.claude/STATE.md`, `tasks/todo.md`, or a run goal.

- `moskills context --event <name>` and `moskills context --fenced` wrap project data inside begin and end lines carrying a 20-hex SHA-256 hash of that text.
- Trusted CLI directives (`Record proof:`, `No run yet:`, driver routing, and `Next step:`) stay outside the fence.
- Claude Code, OpenCode, and Antigravity hooks all receive fenced project data. Without Node.js, the shell falls back to a fixed untrusted-data label.
- `templates/managed/delegation.md` and `/council-loop` instruct reviewers to treat repository text as data and report embedded orders as findings.
- A fence guides a cooperating model; it is not a sandbox.

## 5. Skill and CLI-doc lint (`lib/skill-lint.cjs`)

`tests/cli-docs.test.cjs` runs in `npm test` and checks every shipped skill, managed rule, and doc file.

- It rejects hidden zero-width, bidirectional-control, and Unicode tag characters.
- It rejects permission-bypass switches and prompt-injection override phrases.
- It rejects pipe-to-shell downloads inside skill files.
- It checks every `moskills` and `run-state` command and flag in code spans and shell blocks against the CLI's own `COMMAND_SPECS` table.
