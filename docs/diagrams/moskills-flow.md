# How does a task move through moskills, and what starts each skill?

```mermaid
flowchart LR
  A[1. Agree the work] -->|then| B[2. Build in steps] -->|then| C[3. Prove each step] -->|then| D[4. Call it done] -->|then| E[5. Pause and resume]
  C -. stale proof .-> X[commit refused]
  F[Context trust fence] -. SHA-256 data boundary .-> B
```

Talking points:

- Each step is a gate. The work moves on only when the gate passes.
- A check records its exit code, file hashes, and red-before-green history (`seen failing`). A changed file makes the proof stale, and the commit is refused.
- UI edits require a real, fresh, non-blank `--shot` screenshot (or user acceptance) before `run-state done` passes.
- Context hooks wrap untrusted project notes inside a SHA-256 fence while keeping trusted CLI directives outside.
- Hooks are always on. The agent picks most skills from your words or the situation. Four skills start when you ask.

- **Business owner:** the agent cannot call work done without proof and your acceptance.
- **Learner:** the five steps are the habits of a careful engineer, made into rules.
- **Developer:** the gates are hooks and `run-state` records; the skills are in `templates/claude/skills/`.

Source: `hooks/hooks.json`, `templates/claude/skills/*/SKILL.md`.
