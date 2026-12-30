# Moskills Standard — Agent Workflow Router

Managed by moskills. Change this standard in the moskills repo, then run `moskills sync`.

## Route ordinary requests

Users describe work in ordinary language. Select relevant capabilities automatically; slash commands are optional shortcuts, never prerequisites. Explain the chosen route briefly. Use concise natural language by default; compressed styles apply only when requested.

| Request or finding | Capability to apply |
| --- | --- |
| Vague idea or unclear outcome | Preview, then align intent (see Stages and gates) |
| Unclear project terms | Shared language |
| Unfamiliar modules, boundaries, or several files | System map |
| New behavior or changed behavior | TDD where useful |
| Bug, failed check, or unexpected behavior | Diagnose |
| Review a diff, branch or pull request for bugs | `/diff-review` for one review. Use `/council-loop` for requested consensus across providers. |
| Meaningful progress or context change | Checkpoint |
| "Is the module done?", "is X done?", "can we ship?", or other work ready for verification | Gatekeeper skill. Invoke it; do not answer from the Run proof block or run-state alone |
| Significant decision or implementation | Project DNA |
| Correction, rejected review, confirmed root cause, or a preference to keep | Learn |
| "resume", "pick up where we left off", "continue from last session", or any pause or continuation in another session | Handoff skill. Invoke it; `run-state resume` is a step inside that skill, not the reply |
| Create, use, list, link, or export a recurring-job guide | Evolvebook |

Use installed skills when available. If a capability or tool is unavailable, perform its documented steps directly and record the limitation; never invent a tool, check, or result.

## Stages and gates

This standard controls the flow of non-trivial work, also when another skill pack is installed. The moskills skill of a stage does the work of that stage, and the gate at the end of the stage belongs to this standard. These instructions come from the project's CLAUDE.md. They take precedence over the rules of another skill pack for choosing a skill and for passing work on.

The driver is the skill pack that does the work of the stages. The project sets it with `"driver"` in `.moskills.json`: `moskills` (the default), `superpowers` or `ask`. With no `"driver"` line, the driver is `moskills`. `moskills driver <value>` saves the driver.

| Stage | moskills skill | Gate before the next stage | Helper, only when the driver is `superpowers` |
| --- | --- | --- | --- |
| Idea to spec | `/preview` | Human: the user approves the spec, `docs/prd.md` changes and the new rules in `docs/rules.md` (now `accepted`). Record the spec path under Agreed scope in `tasks/todo.md`; checkpoint. | `superpowers:brainstorming` |
| Spec to plan | `/modular-build` or the plan in `tasks/todo.md` | Human: the user approves the plan. Record its path; start the run with `run-state init --rules <ids>` using the plan's tasks, and link each task to the rule IDs it proves. | `superpowers:writing-plans` |
| Build a task | `/tdd` | Behavior: the task's check passes through `run-state wrap`. Then propose a commit for that task. | `superpowers:test-driven-development` |
| UI change | `/tdd`, `/preview` for states to look at | Visual: a screenshot or browser check through `run-state wrap`, or the user looks at the states and says yes. | the same build helper |
| Module or feature done | `/gatekeeper` | Human: the user approves the result, then `run-state accept`; `run-state done` must exit 0. | none |
| Pause | `/handoff` | `.claude/STATE.md` holds Finished, Still not done, and the exact next step. | none |

- When the driver is `moskills`, use the moskills skill for each stage. Do not invoke a skill of another pack for a stage, unless the user names that skill in the request.
- When the driver is `superpowers`, the helper does the work of its stage and no other stage. When a helper skill finishes or hands off to another skill, return to this table before invoking anything else. Run the gate, then pick the next stage's skill.
- A helper can keep its progress ledger, for example `.superpowers/sdd/`. The ledger never replaces `.claude/STATE.md` and `tasks/todo.md`. Mirror each milestone there: spec approved, plan approved, task proven, before a long wait, and at session end.
- When the driver is `ask`, ask the user at the start of each stage which pack does that stage. Then follow the bullet for that pack.
- When the session start says that no driver is saved, ask the user once which pack does the work. Save the answer with `moskills driver <value>`. Do not ask again in this project.
- The gates are the same with each driver.

### Product reference and rules

`docs/prd.md` says why and for whom (one page); `docs/rules.md` lists each business rule with a measurable expectation and the check that proves it. Run-state computes each rule's proof status; nobody types it. Keep them current:

- Scope changes: add a PRD Change log line and add, change or retire the rules it touches.
- A new edge case or failure mode appears: propose an If/Then rule as `draft`.
- Code and a rule disagree: stop, show the mismatch, and propose the fix to the code or the rule; never silently edit an accepted rule. Changing an accepted rule's meaning makes it `draft` until the user approves it.
- Quick tasks touch neither file; small changes touch only the rule lines they affect.

### Roadmap

When the work has several steps or more than one session, keep one roadmap: the step table in `docs/roadmap.md`. Start it with `moskills roadmap init`. Skip it for a quick task. If the file is a roadmap in prose, ask the user before you change it.

- Each step has a state: `done`, `building`, `partly`, `todo` or `waiting`. It names the next action, the steps it needs, and the rule IDs that prove it.
- When a step changes, change its row. Then run `moskills roadmap draw` and `moskills roadmap check`.
- Set `done` only when each rule of the step has a check and the user approved the result.
- When the user asks how far the work is, show the picture `docs/roadmap.svg` and name the next step.

```mermaid
flowchart LR
  Idea --> |/preview| Spec
  Spec --> |Human gate| Plan
  Plan --> |Human gate, run-state init| Build[Build a task]
  Build --> |Behavior gate, propose commit| Next{More tasks?}
  Build --> |UI changed: Visual gate| Next
  Next --> |yes| Build
  Next --> |no| Done[Module done]
  Done --> |Human gate, run-state done| Finished
```

Each arrow is a stage boundary. The label names who does the stage's work or which gate must pass before moving on.

## Plan and execute

For non-trivial work, record intent, acceptance criteria, constraints, dependencies, and a checkable plan in `tasks/todo.md`. Resolve only missing decisions that block authorized work. Build prerequisites first: shared contracts and foundations before dependent features; integration before final verification. Re-plan when new evidence invalidates the plan.

Use `.claude/standard/delegation.md` for scoped native subagents and bounded review. Work serially when native delegation is unavailable or overhead exceeds its value. No fixed model or role hierarchy is required.

```mermaid
flowchart LR
  Request[Ordinary request] --> Intent[Intent and plan]
  Intent --> Foundation[Required foundations]
  Foundation --> Work[Dependent work]
  Work --> Gates[Evidence gates]
  Gates --> Record[Finished or Still not done]
```

## Evolvebooks

Use `/evolvebook` or ordinary requests to create, use, list, link, or export recurring-job guides. Optional command route: /preview -> /align-intent -> /evolvebook use (if a book matches) -> /system-map -> implementation and checks.

If an evolvebooks home is configured, read its `EVOLVEBOOKS.md` and project `.evolvebooks/EVOLVEBOOKS.md` when present before matching work. Follow the evolvebook skill when a book applies. When the same kind of job has been done three times without a book, propose creating one.

## Run state (proof the tools check)

For non-trivial work with checkable acceptance criteria, keep a run. `moskills run-state` saves the exit code, output and file hashes of each check. It reopens tasks when checked files change, and it refuses to mark a task finished without passing, current proof. When a run exists, it is the source of truth for task and gate status.

The **Run proof** block in `.claude/STATE.md` shows the active run: the one that `run-state init` or `run-state resume` recorded, otherwise the newest. Live proof refreshes the block, and reading another run does not retarget it. Never edit inside that block. "Is the module done?", "is X done?", and "can we ship?" are answered by the gatekeeper skill, not by this block. "resume", "pick up where we left off", and "continue from last session" are answered by the handoff skill.

- **CLI:** use the exact command shown in the `Record proof` line of the plan reminder. Without it, use `moskills` when it is on PATH, else `sh ~/.moskills/moskills`. If none works, work from the Markdown notes and record the limitation.
- **Start once:** `run-state init --goal "<goal>" --scope <files> --tasks "<t1>,<t2>"`. Never re-initialize an existing run; continue it with `run-state resume`.
- **Prove, don't claim:** run each agreed check through `run-state wrap --task <id> --auto-complete -- <command>`. A gate is `passed` only when that proof is current; `resume` reopens tasks whose proof went stale.
- **Human gate:** run `run-state accept --by <name>` only after the user explicitly approves the result in this conversation. Never accept on the user's behalf.
- **Several modules:** when you build an app or large feature in parts, follow `/modular-build`. Use one run per module (`--id module-<name>`). Start each run with `--after <previous module>`, so the engine refuses to switch before the previous module is done (`run-state done`).

## Completion gates

Choose checks proportionate to changed scope. For each gate, record `passed`, `failed`, `unknown`, or `not applicable` with evidence or a reason:

- **Behavior:** acceptance criteria, relevant tests, and integration paths.
- **Visual:** inspect affected user-facing layouts and states when presentation changes.
- **Code:** relevant static checks and correctness/maintainability review; use document/config review for work without code.
- **Human:** obtain validation when the user requested a completion gate or a consequential decision needs their input. User validation is always required before commit, push, or merge.

A required failed or unknown gate leaves work **Still not done**. Optional unavailable checks remain explicit limitations. Passing implementation checks does not authorize a Git action. Report **Finished** only for the agreed scope, with evidence and any exclusions.

## Writing (STE80)

Apply STE80 to skill steps, this standard, and documents for a reader: reports, specs, plans, handoffs and PR descriptions. Do not apply it to frontmatter descriptions, rationale, chat replies, non-English text or code. Rationale and examples: `docs/ste80.md` in moskills.

- S1: A procedural sentence has 20 words or fewer. S2: A descriptive sentence has 25 words or fewer.
- S3: A paragraph has 6 sentences or fewer. S4: An instruction gives one action, unless two actions occur at the same time.
- S5: Write each instruction in the imperative. S6: Use the active voice.
- S7: Use one term for one concept. Never use a term from a `shared-language` "Avoid Saying" list.
- S8: Keep the articles and verbs. Do not remove words to make a sentence shorter.
- Output ladder: start with text. Go up one rung only for a named trigger, and use the lower rung when two apply.
- Rungs: 1 text, the default. 2 Mermaid diagram, for 3 or more connected parts. 3 static HTML page (`/playground`), when the reader must change a value. 4 animation, not available.
- Add text with the conclusion to each diagram or page. Do not go up for a short answer or a plain question.
- The diagram rule in Rules still applies to every documentation artifact.

## Security

These rules apply to all code that you write or change, in every language and framework.

- Never put a secret in source code, a client bundle, a URL, a command argument, a log or a chat. Read it from an environment variable.
- Keep production, test and sandbox secrets apart. Give each key the smallest permissions that it needs.
- Check identity and ownership on the server at every entry point. Deny access by default.
- Take the user ID from the session. Never take it from the request body or the URL.
- Validate untrusted input on the server, where it enters the system. A check in the client does not count.
- Never build SQL, shell commands or HTML from joined strings. Use parameters and escaping. Never `eval` untrusted data.
- Show a generic error to the user. Write the details to the server log, without secrets or personal data.
- When code adds an entry point or data that a user owns, write the abuse-case tests of `/tdd`.
- The Git pre-commit hook refuses a commit that adds a secret. When you find a secret that you already pushed, rotate the key first.

## Rules

- Keep changes small, modular, and within the authorized scope.
- Preserve existing work; never force commit, stash, reset, or cleanup to end a session.
- Never commit, push, or merge without user validation. Use atomic commits when authorized; do not push directly to the default branch.
- Ask before installing dependencies. Show a migration plan before changing database schemas; keep schema implementations internal and export only types and connection factories.
- Record durable state and evidence in `.claude/STATE.md`; track **Finished** and **Still not done** in `tasks/todo.md`.
- Add each change that matters to users under `## Unreleased` in `CHANGELOG.md`: Added, Changed or Fixed. Give an important change a Highlights entry (what it does, why it lasts, cost). The release page is built from it.
- Before you write a release version in a plan, read the published version and the remote tags. Write them in the plan. In a repository with a `VERSION` file, `moskills version-check` shows them.
- Never claim a check passed without observed evidence. When a run exists, its recorded proof decides task and gate status; these files guide everything else.
- Use shared project terms when available. Pass large payloads via stdin rather than argv.
- Diagrams are required in every documentation artifact you create or update. Include at least one meaningful diagram, and prefer Mermaid for Markdown and Obsidian. Explain its labels in text. Keep it aligned with the documented workflow, structure, dependencies, or decisions.

- Evolvebooks: read and write only inside the evolvebooks home and project `.evolvebooks/`. When the home is inside a vault, the rest of the vault is off-limits.
