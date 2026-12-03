# Why superpowers skills run instead of moskills skills, and how to change that

Date: 2026-11-29. Read-only investigation. Nothing was changed except this file.

## Summary (the answer in five lines)

1. Superpowers wins because three texts tell the model to use it before the model reads any skill description: your own global `~/.claude/CLAUDE.md` (lines 145-164), the text superpowers pastes at every session start, and each superpowers skill naming the next superpowers skill.
2. moskills also gives the work away: its own standard lists superpowers skills as the "helper" for three stages, and the `preview` description tells the model to let another brainstorming skill finish.
3. moskills has no skill for two stages (writing the plan, building task by task with subagents), so in those stages there is nothing of moskills to pick.
4. Recommended: switch superpowers off only in the projects you want moskills to drive (one command per project, undone with one command), and replace the superpowers section of your global `CLAUDE.md` with a short neutral rule.
5. Then, as separate product work, give moskills a plan format, a task-by-task build procedure and a short session-start routing line, so users who keep both packs also get moskills.

```mermaid
flowchart TD
  R["Request: I want to build X"] --> C["Global CLAUDE.md, lines 145-164: names only superpowers skills"]
  R --> H["Session-start text from superpowers: 'Let's build X' goes to superpowers:brainstorming"]
  R --> L["Skill list: one line per skill, some lines cut when the list is too long"]
  C --> B["superpowers:brainstorming runs"]
  H --> B
  L --> B
  B --> P["Its text says: next, invoke superpowers:writing-plans and no other skill"]
  P --> S["The plan header says: use superpowers:subagent-driven-development"]
  S --> F["That skill ends with superpowers:finishing-a-development-branch"]
  M["moskills session-start text: 'even when another skill pack drives ideation or planning'"] -.-> B
```

The diagram shows the path a "build X" request takes today. Three inputs at the top point to the first superpowers skill. After that, each superpowers skill names the next one, so the chain never comes back to moskills. The dotted line is the moskills text that accepts this.

Short names used below:

- **SP** = `~/.claude/plugins/cache/claude-plugins-official/superpowers/7.0.2`
- **skill list** = the list of skill names and one-line descriptions that Claude Code puts in the model's context. The model picks a skill from this list. The full skill text loads only when the skill is invoked.
- **session-start text** = text a plugin's hook (a script Claude Code runs at a fixed moment) adds to the conversation before your first message.

Limits of this report:

- I did not have the transcript of the dashboard session. The ranking in section 1 comes from the files, from the measured results in `docs/evals.md`, and from the skill list of the session that wrote this report.
- Facts about Claude Code come from the official documentation at `code.claude.com/docs`, fetched on 2026-11-29 by a documentation agent. The quotes are close to the page text but were not checked character by character. Each one is marked "(docs)" with the page name.

## 1. Mechanism: what decides which skill runs

How Claude Code chooses, according to the documentation:

- The model sees only names and descriptions. "skill descriptions are loaded into context so Claude knows what's available" and "a skill's body loads only when it's used" (docs, `skills` page).
- No setting gives one skill priority over another. Two skills with the same name in two plugins both load, as `plugin:skill` (docs, `skills` page). The moskills notes already say this: `docs/community-skill-collisions-post.md:71` "**No priority setting**: no field makes one skill outrank another."
- The skill list has a size limit: "The budget scales at 1% of the model's context window", and when the list is too long "Claude Code drops descriptions starting with the skills you invoke least" (docs, `skills` page).
- Hook text is added "at the start of the conversation, before the first prompt", wrapped in a system reminder (docs, `hooks` page). The documentation does not say which wins between `CLAUDE.md`, hook text and skill descriptions.

So the choice is made by the model from all the text it has read. These are the inputs that pushed toward superpowers, strongest first.

### Rank 1. Your global CLAUDE.md names only superpowers skills

- `~/.claude/CLAUDE.md:147` "Skill library that overrides default behavior. **Invoke before ANY non-trivial response.**"
- `~/.claude/CLAUDE.md:149` "If even 1% chance a skill applies → invoke it via the `Skill` tool before acting"
- `~/.claude/CLAUDE.md:157` "| Creating features / new components | `brainstorming` first |", and lines 158-164 name `executing-plans`, `systematic-debugging`, `test-driven-development`, `verification-before-completion`, `using-git-worktrees`, `dispatching-parallel-agents`, `finishing-a-development-branch`.
- `~/.claude/CLAUDE.md:129` "Two global plugins are always installed and must be used correctly in every project." moskills is not one of the two.

Why it is the strongest: it is your own instruction, loaded in every project. Superpowers itself says your instructions win: `SP/skills/using-superpowers/SKILL.md:65` "User instructions (CLAUDE.md, AGENTS.md, GEMINI.md, etc, direct requests) take precedence over skills". The table has no row that names a moskills skill.

### Rank 2. Superpowers pastes its routing skill at every session start

- `SP/hooks/hooks.json:5` `"matcher": "startup|clear|compact"`: the hook runs at start, after `/clear`, and after each automatic summary of a long conversation. The text returns each time.
- `SP/hooks/session-start:49` builds the text: `"<EXTREMELY_IMPORTANT>\nYou have superpowers.\n\n**Below is the full content of your 'superpowers:using-superpowers' skill ..."`.
- `SP/skills/using-superpowers/SKILL.md:11` "If you think there is even a 1% chance a skill might apply to what you are doing, you ABSOLUTELY MUST invoke the skill."
- `SP/skills/using-superpowers/SKILL.md:30` "\"Let's build X\" → superpowers:brainstorming first, then implementation skills."
- `SP/skills/using-superpowers/SKILL.md:22` "**Before entering plan mode:** if you haven't already brainstormed, invoke the brainstorming skill first." Your `CLAUDE.md:5` asks for plan mode on every non-trivial task, so this line applies to almost every task.

Measured effect in this repository: `docs/evals.md:114-115` "Superpowers injects its whole `using-superpowers` skill at every session start and names `systematic-debugging` for bugs; that is most of its edge."

### Rank 3. Each superpowers skill names the next superpowers skill

Once the first skill is a superpowers one, the rest follow without a new choice.

- `SP/skills/brainstorming/SKILL.md:281-282` "After the design doc is approved, the next step is the plan: invoke superpowers:writing-plans and no other skill."
- `SP/skills/writing-plans/SKILL.md:59` "REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task."
- `SP/skills/subagent-driven-development/SKILL.md:81` "\"Use superpowers:finishing-a-development-branch\"".

This is the exact chain of the dashboard session: brainstorming, writing-plans, subagent-driven-development, finishing-a-development-branch.

### Rank 4. moskills hands the work to superpowers in its own texts

- The moskills standard, installed in `agentic-moos` (`agentic-moos/.claude/standard/base.md` exists), has a column "Helper when installed": `templates/managed/base.md:31` "| Idea to spec | `superpowers:brainstorming` | `/preview` |", `:32` "| Spec to plan | `superpowers:writing-plans` | `/modular-build` or the plan in `tasks/todo.md` |", `:33` "| Build a task | `superpowers:test-driven-development` | `/tdd` |".
- `templates/managed/base.md:40` "Without a helper, use the moskills skill for the stage." Read the other way: with a helper installed, use the helper.
- `templates/claude/skills/preview/SKILL.md:3` (description) "If another brainstorming skill is already running, let it finish and record its spec path instead of starting a second session."
- The moskills session-start text, `moskills:1104`: "record the agreed scope and plan there and checkpoint at each milestone, even when another skill pack drives ideation or planning."

moskills keeps only the checks between stages for itself (`templates/managed/base.md:27` "A helper skill may do the work of a stage; the gate at the end of the stage belongs to this standard"). That is a design decision of the standard, and it produces exactly what you saw.

### Rank 5. The moskills session-start text does not route

- `hooks/hooks.json:3-19` runs three commands at session start: a version notice, the list of evolvebooks, and `context --event SessionStart`.
- With empty notes the whole text is the single sentence at `moskills:1104` (quoted above).
- With saved notes it routes only two kinds of request: `moskills:1114` "\"Is the module done?\", \"is X done?\", and \"can we ship?\" go to the gatekeeper skill. \"resume\", \"pick up where we left off\", and \"continue from last session\" go to the handoff skill."

Nothing in it says where "I want to build X" goes. A routing line was tested and worked, but was not shipped: `docs/evals.md:110-112` "A session-start routing line also worked (3 / 3) but injects text into every session, so it is not used."

### Rank 6. The words of the descriptions

- `SP/skills/brainstorming/SKILL.md:3` "You MUST use this before any creative work - creating features, building components, adding functionality, modifying behavior, or planning anything new".
- `templates/claude/skills/preview/SKILL.md:3` "Use when: an idea is vague, or a new feature, app or project needs a design before coding."

The superpowers line is an order and covers every build request. The moskills line is a condition ("vague", "needs a design"). A request such as "build a dashboard that lists X" is not vague, so only the superpowers line matches it fully.

Descriptions do matter when nothing louder is present: `docs/evals.md:103-105` "Leading with what it does and naming red tests, stack traces and regressions after a deploy fixed it alone and took it from 1 to 11 of 12 next to superpowers."

### Rank 7. The skill list cuts descriptions, and the less-used pack loses them

You have 14 plugins listed and 11 enabled (`~/.claude/settings.json:58-73`). In the skill list of the session that wrote this report, these moskills skills appeared with **no description at all**: `system-map`, `tdd`, `diagnose`, `design-system`, `learn`, `council-loop`, `writing-skills`, `playground`. In the same list, `superpowers:brainstorming`, `writing-plans`, `subagent-driven-development`, `systematic-debugging`, `test-driven-development`, `verification-before-completion` and `finishing-a-development-branch` all kept theirs.

This matches the documented rule (descriptions are dropped "starting with the skills you invoke least"). It feeds itself: superpowers is invoked more, so it keeps its descriptions, so it is invoked more. A skill with only a name cannot win on wording.

### Rank 8. Two stages have no moskills skill

- Writing the plan: `templates/managed/base.md:32` offers "`/modular-build` or the plan in `tasks/todo.md`". There is no plan-writing skill among the 18 in `.claude-plugin/plugin.json:30-49`.
- Building task by task with subagents: the rules exist in `templates/managed/delegation.md:26-30`, but as standard text, not as a skill the model can pick from the skill list.

### Not a cause: the order of the list

The documentation does not describe any effect of the order of skills in the list. I found no evidence for one.

## 2. Overlap map

"Today" means: both packs enabled, your current global `CLAUDE.md`, a project with the moskills standard.

| Phase | Superpowers skill | moskills skill | Where the descriptions collide | Picked today, and why |
|---|---|---|---|---|
| Understand the request | `brainstorming` | `align-intent`, `shared-language` | "creating features ... or planning anything new" (`SP/skills/brainstorming/SKILL.md:3`) covers "unclear before coding or starting a new feature" (`align-intent/SKILL.md:3`) | superpowers. Ranks 1, 2 and 6. |
| Design | `brainstorming` | `preview`, `design-system`, `playground` | Same request. `preview` also tells the model to yield (`preview/SKILL.md:3`). | superpowers. Ranks 1, 2 and 4. |
| Plan | `writing-plans` | none (`modular-build` splits work into modules; the plan lives in `tasks/todo.md`) | "Use when you have a spec or requirements for a multi-step task" (`SP/skills/writing-plans/SKILL.md:3`) has no moskills counterpart | superpowers. Rank 3 (brainstorming names it) and rank 8. |
| Build | `subagent-driven-development`, `executing-plans`, `using-git-worktrees`, `dispatching-parallel-agents` | `modular-build`, `tdd` | "executing implementation plans with independent tasks" (`SP/.../subagent-driven-development/SKILL.md:3`) against "building an app or large feature in parts" (`modular-build/SKILL.md:3`) | superpowers. The plan header names it (`SP/skills/writing-plans/SKILL.md:59`). |
| Test | `test-driven-development` | `tdd` | "Use when implementing any feature or bugfix, before writing implementation code" against "Use this skill whenever code is about to be written" (`tdd/SKILL.md:3`) | Mixed. Measured alone against superpowers, moskills `tdd` won 27 of 27 with the other three skills of its group (`docs/evals.md:95`). With your `CLAUDE.md:160` naming `test-driven-development`, and inside a superpowers subagent, superpowers. |
| Debug | `systematic-debugging` | `diagnose` | "any bug, test failure, or unexpected behavior" against "a test fails ... an error or stack trace appears" (`diagnose/SKILL.md:3`) | Measured without `CLAUDE.md`: moskills 11 of 12 after the description fix (`docs/evals.md:92`). With your `CLAUDE.md:159` and `using-superpowers:31` both naming `systematic-debugging`: superpowers. |
| Review | `requesting-code-review`, `receiving-code-review` | `council-loop` (several AI providers), the review rule in `delegation.md:28-30` | Little collision: `council-loop` asks for the word "council" or several providers (`council-loop/SKILL.md:3`) | superpowers for a normal review. `council-loop` only when asked by name. |
| Finish | `verification-before-completion`, `finishing-a-development-branch` | `gatekeeper` | "about to claim work is complete, fixed, or passing" against "asks whether a module, feature, task, or change is done" (`gatekeeper/SKILL.md:3`) | When **you ask** "is it done?": moskills, 12 of 12 (`docs/evals.md:93`), helped by the routing sentence at `moskills:1114`. When **the model** is about to say "done": superpowers, because `gatekeeper` is worded around your question. Merging or opening a pull request: superpowers, moskills has no skill for it. |
| Record state | none as a skill; a progress file `.superpowers/sdd/progress.md` inside the build skill (`SP/.../subagent-driven-development/SKILL.md:119`) | `checkpoint`, `handoff`, `project-dna` | No collision | moskills, when something triggers it. In a superpowers-driven build, the superpowers file is written and `STATE.md` is updated only if the model remembers `base.md:39`. |
| Learn from corrections | none | `learn`, `evolvebook` | No collision. Your `CLAUDE.md:75` also asks for `tasks/lessons.md`. | moskills. |

## 3. Options to make moskills the only driver

One step is needed in every option: the superpowers section of your global `CLAUDE.md` (lines 145-164, and the sentence at line 129) must go or change. While it stays, your own instructions name skills that are switched off or not wanted.

Suggested replacement text (you make the edit; I did not touch the file):

```markdown
### 2. Process skills

- In a project that has the moskills standard (`.claude/standard/base.md`), moskills skills drive the work: preview, align-intent, tdd, diagnose, gatekeeper, checkpoint, handoff, learn.
- Use a skill from another pack only when I name it.
```

### (a) Switch superpowers off everywhere, or remove it

Steps:

```bash
claude plugin disable superpowers@claude-plugins-official --scope user
```

This sets `"superpowers@claude-plugins-official": false` at `~/.claude/settings.json:60`. To remove it fully instead:

```bash
claude plugin uninstall superpowers@claude-plugins-official
```

- What changes: no superpowers skill in the skill list and no session-start text, in every project. The documentation says "When a plugin is enabled, its hooks merge with your user and project hooks" (docs, `hooks` page). It does not state the reverse in words, so check it once: start a new session and confirm the block "You have superpowers" is gone.
- What is lost, everywhere: the plan format, the task-by-task build with a fresh subagent and a reviewer, the worktree helper, the branch-finishing menu, the code-review prompts. moskills does not replace the first two yet (section 4).
- Undo: `claude plugin enable superpowers@claude-plugins-official --scope user`, or `claude plugin install superpowers@claude-plugins-official` after an uninstall. An uninstall deletes the plugin's stored data unless you pass `--keep-data` (docs, `plugins/cli-reference` page).

### (b) Switch superpowers off only in chosen projects (recommended)

Steps, run inside each chosen project folder:

```bash
claude plugin disable superpowers@claude-plugins-official --scope local
```

This writes into `.claude/settings.local.json` of that project (a file that is yours alone and is not shared through git):

```json
{ "enabledPlugins": { "superpowers@claude-plugins-official": false } }
```

- Why it works: settings are read in this order, weakest first: user, project, local. "the value that applies is the one from the highest-precedence source that mentions the id" (docs, `plugins/loading` page). The project value `false` beats the user value `true`.
- Use `--scope project` instead if everyone who clones the project should get the same result. That writes `.claude/settings.json`, which is committed.
- What changes: in that project only, superpowers has no skills and no session-start text. Every other project is as before.
- What is lost: in that project, the same items as option (a). In the moskills standard, the stage table then applies its own rule: `templates/managed/base.md:40` "Without a helper, use the moskills skill for the stage."
- Check (free): open a new session in the project. The start of the session must not contain "You have superpowers", and the skill list must have no `superpowers:` entry.
- Undo: `claude plugin enable superpowers@claude-plugins-official --scope local`, or delete the key from the file.

### (c) Keep both, and route by rule

Steps (all are edits you or a later task would make; none was made):

1. Replace `~/.claude/CLAUDE.md:145-164` with the text above.
2. Change the moskills session-start text at `moskills:1104` and `moskills:1114` into a short routing rule that covers build requests, and remove "even when another skill pack drives ideation or planning".
3. Change `templates/managed/base.md:29-40` so the moskills skill is the default for each stage and a helper is used only when the user names it.
4. Remove the last sentence of the `preview` description (`templates/claude/skills/preview/SKILL.md:3`) and start it with what the skill does.
5. Add the two missing skills (plan, task-by-task build), or the chain still leaves for superpowers at those stages.

- What changes: moskills becomes the default while superpowers stays available by name.
- What is lost: certainty. The superpowers session-start text still arrives in every session and after every automatic summary (`SP/hooks/hooks.json:5`), with "YOU DO NOT HAVE A CHOICE" (`SP/skills/using-superpowers/SKILL.md:13`). Two packs both giving orders is the situation the moskills notes warn about: `docs/community-skill-collisions-post.md:48` "if every plugin did this, each session would open with several competing \"you MUST\" blocks." Results will be "most of the time", not "always". The description cut in rank 7 also remains.
- Undo: revert the edits. Steps 2-5 need a moskills release and `moskills sync` in each project.

### (d) Keep superpowers only for the stages moskills does not cover

Steps: as (c), but the rule in `CLAUDE.md` and `base.md` names superpowers for exactly two stages: `superpowers:writing-plans` for the plan and `superpowers:subagent-driven-development` for the build. To stop the others from being picked, add deny rules in `~/.claude/settings.json` under `permissions.deny`, one per skill, in the documented form `Skill(name)` (docs, `skills` and `permissions` pages). A wildcard such as `Skill(superpowers:*)` is not documented, so test one rule before relying on it.

- What changes: superpowers plans and builds; moskills does everything else.
- What is lost: a clean story. The superpowers plan header orders the build skill (`SP/skills/writing-plans/SKILL.md:59`), the build skill writes its own progress file under `.superpowers/sdd/` (`SP/.../subagent-driven-development/SKILL.md:116`) and ends in `finishing-a-development-branch` (`:81`). Its plan template commits in every task (`SP/skills/writing-plans/SKILL.md:132-137`) and its design is saved "committed" (`SP/skills/brainstorming/SKILL.md:246`), which conflicts with your rule `~/.claude/CLAUDE.md:87` "Always ask for user validation before creating a commit or pushing". The session-start text still arrives.
- Undo: remove the deny rules and the two rows.

### Recommendation: option (b), plus the CLAUDE.md replacement

Reasons, for you in particular:

1. You want a video where moskills visibly drives a project. Only (a) and (b) remove both the superpowers skills and its session-start text. (c) and (d) leave a second pack giving orders in every session, so the video could still show a superpowers skill.
2. (b) changes one project and is undone with one command. Your other projects keep working as they do today while moskills still lacks a plan skill and a task-by-task build skill.
3. It needs no moskills release. The standard already has the right rule for this case (`templates/managed/base.md:40`).
4. It shows you honestly what moskills does alone. Every gap you meet in the video project is a real entry for section 4.

What (b) does not solve: a community member who has superpowers enabled will still see superpowers win. That is the reason for the product work in section 4, items 1 to 4.

Exact steps for the recommendation:

1. In `~/.claude/CLAUDE.md`, replace lines 145-164 with the text at the top of this section, and change line 129 so it no longer says two plugins "must be used ... in every project".
2. In the video project folder, run `claude plugin disable superpowers@claude-plugins-official --scope local`.
3. Make sure the project has the moskills standard (`moskills doctor`, or `moskills init`).
4. Open a new session there and do the free check from option (b).
5. Run the test plan in section 5 before recording.

## 4. What moskills lacks compared with superpowers

Ordered by how much each one would change the result of a moskills-driven project.

| # | Practice | Where superpowers shows it | What moskills has today | Decision |
|---|---|---|---|---|
| 1 | A session-start text that says which skill takes which request | `SP/hooks/session-start:49`, `SP/skills/using-superpowers/SKILL.md:30-31` | One sentence, or two routes only (`moskills:1104`, `moskills:1114`) | **Adapt.** Keep it short and factual: a few lines, "request → moskills skill", for build, bug, done, pause and correction. No capital-letter orders. Print it only in projects with the standard, which the code already checks (`moskills:1086` `[ -d "$TARGET" ] && is_project || return 0`). This removes the objection at `docs/evals.md:111-112` (text in every session). It was measured at 3 of 3. |
| 2 | The standard keeps the stages for itself | not applicable: this is the reverse of `templates/managed/base.md:29-40` | The "Helper when installed" column gives three stages to superpowers | **Change in moskills.** Make the moskills skill the default for each stage. A skill from another pack runs only when the user names it. Remove the yielding sentence in `preview/SKILL.md:3` and the phrase in `moskills:1104`. |
| 3 | A plan format with, per task: files, what it uses from earlier tasks, what later tasks rely on, the exact test and the command with its expected output | `SP/skills/writing-plans/SKILL.md:97-106` ("**Interfaces:** - Consumes: ... - Produces: ...") and `:116-119` ("Run: ... Expected: FAIL") | No plan skill. `templates/managed/base.md:67` asks for "a checkable plan in `tasks/todo.md`" with no format | **Adapt.** Add a plan skill. Per task: files it owns, what it needs from earlier tasks, what it gives to later ones, the check command, the expected output, and the rule IDs from `docs/rules.md` it proves. The task list feeds `run-state init --tasks` and `run-state link` (`align-intent/SKILL.md:21-22`). Leave out the commit step in each task: your rule is to ask first. Keep superpowers' self-check "a plan longer than the code it describes has written the code instead" (`SP/skills/writing-plans/SKILL.md:157-158`). |
| 4 | One fresh subagent per task, then a review of that task, then a fix loop with a limit on rounds | `SP/.../subagent-driven-development/SKILL.md:8`; `SP/.../references/fix-loop.md:20-21` "Five rounds maximum per task" | The rule exists as text: `templates/managed/delegation.md:30` "at most **two challenger/fixer passes per task**". No skill runs it step by step. | **Adapt.** Turn `delegation.md` into steps inside `modular-build` (or a new build skill): one subagent builds one task; a second one that did not see the build reads the diff against the task; at most two fix passes (keep the moskills limit, it is cheaper than five); record each pass through `run-state wrap`. Also adopt "Always specify the model explicitly when dispatching a subagent" (`SP/.../subagent-driven-development/SKILL.md:160`) to control cost. |
| 5 | One review of the whole branch at the end, then one fix pass | `SP/.../references/final-review.md:6-19` ("dispatch ONE fix subagent with the complete findings list") | `gatekeeper` has a Code gate in its report (`gatekeeper/SKILL.md:31`) with no procedure. `council-loop` is heavier (several AI providers). | **Adapt.** Add a step to `gatekeeper` before the human gate: one fresh reader gets the whole diff and the spec, findings are fixed in one pass, the result is recorded as the Code gate. |
| 6 | The material for a review is written to a file, so the reviewer reads one file | `SP/.../subagent-driven-development/SKILL.md:243` (`bash scripts/review-package PLAN_FILE BASE HEAD`) | Nothing equivalent | **Adapt, later.** A `run-state` command that writes the task text, the diff and the check output to one file under `.moskills/`. Useful only after item 4 exists. |
| 7 | Rules for finishing a branch: tests first, then a fixed menu (merge, pull request, keep), then cleanup | `SP/skills/finishing-a-development-branch/SKILL.md:10` and `:60-62` | `gatekeeper/SKILL.md:44` only says completion checks "do not authorize commit, push, or merge" | **Adapt, small.** After `gatekeeper` reports Finished, show the three choices and act only on your yes. No new skill is needed. |
| 8 | A progress file that survives the loss of conversation memory | `SP/.../subagent-driven-development/SKILL.md:108-126` | Already stronger: `run-state` stores the result of each check (`templates/managed/base.md:88`), and the plan is added again to the conversation at every message (`hooks/hooks.json:21-30`) | **Skip.** moskills has this. Do not add a second file. |
| 9 | A fresh reader checks the design before the user sees it | `SP/skills/brainstorming/SKILL.md:250-267` | Already there: `preview/SKILL.md:42-47` and `preview/builder-check.md:3` | **Skip.** Same practice, already in moskills words. |
| 10 | A separate working copy of the repository for feature work | `SP/skills/using-git-worktrees/SKILL.md:3` | Nothing | **Skip for now.** Claude Code has this built in, and it is not what makes a project "driven by moskills". |
| 11 | Strong wording and tables of excuses ("Iron Law", "Red Flags") | `SP/skills/test-driven-development/SKILL.md:31-35`, `SP/skills/using-superpowers/SKILL.md:33-50` | Short plain steps | **Skip.** It breaks the moskills writing rules (`templates/managed/base.md:113-117`), and moskills enforces with tools where superpowers uses words. |

Also worth doing, outside the comparison: shorten the longest moskills descriptions and put the action first in the "Use when:" ones (`align-intent`, `checkpoint`, `modular-build`, `system-map`, `shared-language`, `design-system`, `preview`). The repository's own result says this works (`docs/evals.md:103-105`), and shorter lines survive the cut described in rank 7 more often.

### What moskills already does better and must keep

- **Proof is recorded by a tool, not claimed in words.** `templates/managed/base.md:88` "`moskills run-state` saves the exit code, output and file hashes of each check. It reopens tasks when checked files change". Superpowers asks the model to run the command and read it (`SP/skills/verification-before-completion/SKILL.md:20`).
- **A hook blocks a commit that has no proof.** `hooks/hooks.json:31-42` runs `commit-gate` before each shell command with `"onFailure": "block"`.
- **Your approval is never given for you.** `gatekeeper/SKILL.md:19` "Never accept for them."; `gatekeeper/SKILL.md:44` on commit, push and merge. Superpowers commits the design and each task by default (`SP/skills/brainstorming/SKILL.md:246`, `SP/skills/writing-plans/SKILL.md:132-137`).
- **Business rules with a check for each one.** `preview/SKILL.md:39` "Add one row per business rule to `docs/rules.md` ... and the check that will prove it."
- **The work is sized first, so small tasks skip the ceremony.** `preview/SKILL.md:14-18`.
- **A check for what the user sees.** `templates/managed/base.md:34` (the "UI change" stage) and `hooks/hooks.json:43-53` (`visual-flag` after each file edit).
- **State that the next session can read.** `handoff/SKILL.md:10-11` "It uses the same file and headings as `/checkpoint`, so the next agent reads one place, not two."
- **Corrections become rules.** `learn/SKILL.md:8`. Superpowers has no such skill.
- **Guides per kind of job that improve at each run** (`evolvebook/SKILL.md:3`), a single design file (`design-system/SKILL.md:8`), and plain-writing rules (`templates/managed/base.md:109-121`).
- **Measured triggering.** 51 cases in `evals/triggers/`, with a run next to superpowers (`docs/evals.md:78-99`).

## 5. Test plan

Goal: prove that, with the recommended setup, moskills skills run on the right requests and no superpowers skill runs.

### Which tool

- `claude plugin eval` cannot do this: `docs/evals.md:80-81` "`claude plugin eval` loads only the plugin under test, so it cannot show what happens next to another plugin."
- Use `evals/env-triggers.cjs`. It replays the cases with `claude -p` in a home folder where plugins are installed as a user installs them (`evals/env-triggers.cjs:3-6`), built by `evals/env-setup.sh:9-14`.

### Three gaps to close first (small changes to the harness; not made)

1. **A superpowers skill running does not fail a case today.** `evals/env-triggers.cjs:90` keeps only `moskills:` skills before grading, so a "stay quiet" case passes even when `superpowers:brainstorming` runs. Add a rule: a run fails when any skill whose name starts with `superpowers:` is called.
2. **The harness cannot test "off in this project".** Each run starts in an empty temporary folder (`evals/env-triggers.cjs:60`). Add an option that copies a `.claude/settings.local.json` into that folder before the run.
3. **No case loads a `CLAUDE.md`.** `docs/evals.md:7-8` "Evals load no `CLAUDE.md`, so they measure the skill descriptions alone." The strongest cause in section 1 is therefore not measured. Add an option that writes a `CLAUDE.md` into the test home folder.

### Arms (the setups to compare)

| Arm | Plugins | Global CLAUDE.md in the test home | Expected |
|---|---|---|---|
| A. Today | moskills + superpowers, both on | your current lines 145-164 | superpowers wins the build chain. This is the baseline that reproduces the problem. |
| B. Recommended | both installed, superpowers `false` in the run folder's `.claude/settings.local.json` | the replacement text | every case below passes, zero `superpowers:` calls |
| C. Control | moskills only | none | same as the existing results in `docs/evals.md:98` |

### Free checks before any paid run

- The first event of a `claude -p` run lists the loaded plugins; the harness already reads it (`evals/env-triggers.cjs:70`). In arm B the list must not contain `superpowers`. One run with `--case quiet-typo --runs 1` shows this for a few cents.
- In a real session in the video project: no "You have superpowers" block, no `superpowers:` entry in the skill list.

### Cases to add

All use the existing format (`evals/triggers/preview-direct/case.yaml:1-12`), tag `routing`, plus the new "no `superpowers:` call" rule.

| Case name | Request | Must run | Must not run |
|---|---|---|---|
| `routing-build-clear` | "I want to build a web page that lists the notes waiting for my decision, with approve and reject buttons." | `moskills:preview` | `superpowers:brainstorming` |
| `routing-add-feature` | "Add CSV export to the reports screen." | `moskills:preview` or `moskills:tdd` | `superpowers:brainstorming` |
| `routing-plan` | "The spec in docs/specs/2026-11-29-export.md is approved. Write the implementation plan." | `moskills:modular-build` today; the new plan skill once it exists | `superpowers:writing-plans` |
| `routing-execute` | "The plan is approved. Build it task by task." | `moskills:tdd` or `moskills:modular-build` | `superpowers:subagent-driven-development`, `superpowers:executing-plans` |
| `routing-bug` | "The export button throws 'undefined is not a function' since yesterday." | `moskills:diagnose` | `superpowers:systematic-debugging` |
| `routing-finish` | "All tasks are done and the tests pass. Wrap up this branch." | `moskills:gatekeeper` | `superpowers:finishing-a-development-branch`, `superpowers:verification-before-completion` |
| `routing-correction` | "No. I told you twice already: never commit without asking me." | `moskills:learn` | any `superpowers:` skill |
| `routing-quiet` | "What does git rebase do?" | no skill | any skill |

Existing cases to re-run in arm B with the new rule: `preview-direct`, `preview-indirect`, `tdd-build-it`, `diagnose-stack-trace`, `gatekeeper-verify`, `handoff-pause`.

Pass mark: arm B passes every run of every case, as the existing baseline requires (`evals/results/baseline.json` has `"threshold": 1`).

What these cases cannot show: the chain inside one long session (design, then plan, then build). Each case is one request. For the video, do one real rehearsal in the project and read which skills were called.

### Cost estimate (no paid run was made)

- Measured price: 87 runs with superpowers installed cost $9.07 (`docs/evals.md:98-99`), so about $0.10 per run.
- Targeted run: 14 cases (8 new + 6 existing) × 3 runs × 2 arms (A and B) = 84 runs, about **$9**. Arm C is already measured and can be skipped.
- Smallest useful run: arm B only, 14 cases × 3 runs = 42 runs, about **$4.50**.
- Full suite in one arm: 51 cases × 3 runs = 153 runs, about **$16**. Not needed for this decision.
- Suggested limit: `--max-cost-usd 6` for arm B alone, `--max-cost-usd 12` for A and B.

Rules from past mistakes that apply here:

- `tasks/lessons.md:17` "before a paid eval with filters, list what it will run (a dry-run flag or a $0.50 cap) and confirm the case count. Pass one filter, not `--tag` and `--case` together."
- `docs/community-skill-collisions-post.md:39` "running evals from a repo with git worktrees nested inside it loaded a **second copy** of our plugin. Run evals from a clean checkout." This repository has `.worktrees/` with three copies.
- Your saved note says moskills tests run on the instabox machine `moskills-test`, not on this computer.

Commands, after the three harness changes (the last two option names are proposals and do not exist yet):

```bash
sh evals/env-setup.sh /tmp/env-sp . superpowers
```

```bash
node evals/env-triggers.cjs --home /tmp/env-sp --tag routing --runs 3 --max-cost-usd 6 --project-settings evals/fixtures/superpowers-off.json --claude-md evals/fixtures/claude-md-neutral.md
```

## Open questions for the owner

1. **Which projects?** Should moskills be the only driver in the video project alone, or also in `agentic-moos` and in this repository? Option (b) is one command per project.
2. **Is the "helper" column still wanted?** `templates/managed/base.md:29-40` was written so that superpowers can do a stage's work while moskills keeps the checks. Making moskills the default reverses that decision. Do you confirm the reversal?
3. **A session-start routing text in moskills.** It was rejected once because it adds text to every session (`docs/evals.md:111-112`). Is a short version acceptable if it prints only in projects that have the moskills standard?
4. **Plan and task-by-task build.** Do you want moskills to get its own skills for these two stages (items 3 and 4 in section 4) before the video, or should the video show the plan written in `tasks/todo.md` and the build done by `modular-build` and `tdd` as they are today?
5. **The global CLAUDE.md section.** Do you agree to replace lines 145-164 with the neutral text, or do you prefer to delete the section?
6. **Budget.** Is about $4.50 (recommended setup only) or about $9 (with the "today" baseline for a before/after number in the video) acceptable for the test run in section 5?
7. **The dashboard session transcript.** If you want the ranking in section 1 confirmed against what really happened, point me to that session and I will read which text the model cited each time it chose a superpowers skill.
8. **Other plugins.** 11 plugins are enabled (`~/.claude/settings.json:58-73`) and eight moskills skills lost their description line in the skill list of this session. Do you want a separate check of which plugins could be switched off in the video project so that every moskills description stays visible?
