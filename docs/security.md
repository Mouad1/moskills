# Security baseline

moskills adds three layers against the holes that AI-written code ships most often. These are secrets in the repository, entry points without server checks, and input that becomes a command. Each layer works without the agent having to remember a checklist.

```mermaid
flowchart LR
  R["Security rules<br/>(base.md, every session)"] -->|prevents| W[Code the agent writes]
  W --> T["Abuse-case tests<br/>(/tdd, run-state wrap)"]
  T -->|detects behavior holes| G[gatekeeper and CI]
  W --> S["Secret check<br/>(git pre-commit)"]
  S -->|refuses the commit| C[git history stays clean]
```

Labels: the rules stop a hole before the code exists. The abuse-case tests catch what the running code allows. The secret check refuses a commit that adds a key, because a pushed key must be rotated.

| Layer | Prevents | Detects | Runs on its own | Lasts |
| --- | --- | --- | --- | --- |
| Abuse-case tests | – | behavior holes | in CI and gatekeeper | yes |
| Security rules | yes | – | every session | yes |
| Secret check | irreversible leaks | yes | every commit | yes |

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
