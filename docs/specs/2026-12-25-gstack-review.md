# What moskills can use from gstack

The biggest gap was a routine code review. A passing run can miss a regression, especially when a patch changes its own tests.
A user who wants one review should not need accounts with several providers.

## Priorities

| Priority | Source idea | Decision for moskills | How to check it |
| --- | --- | --- | --- |
| 1 | [gstack review](https://github.com/garrytan/gstack/blob/main/review/SKILL.md.tmpl) | Add [diff-review](../../templates/claude/skills/diff-review/SKILL.md). Trace the failure and check whether an edited test still catches it. | The [shipping case](../../evals/review/boundary/case.yaml) has green CI and an off-by-one error. |
| 2 | [Evidence in PRs](https://github.com/garrytan/gstack/blob/main/ship/SKILL.md.tmpl) | Compare [task proof with Git blobs](../../lib/diff-report.cjs) before writing a PR. Keep publication separate. | Change a proven file after committing. Only the local report should go stale. Prove the edit and the PR report should go stale instead. |
| 3 | [Per-skill context costs](https://github.com/garrytan/gstack/blob/main/docs/context-bill.md) | [Measure source bytes](../../evals/skill-size.cjs) for each plugin skill. Make the total frontmatter limit optional. | Check the limit at the measured total, then one byte below it. |
| 4 | [Skill contracts](https://github.com/garrytan/gstack#install) | Check ten output formats. Allow one optional correction for Claude reviews. | Run the [review suite](../evals.md#review-behavior) and count missed findings and false alarms separately. |

## How to use the report

Run `moskills run-state diff-report --base origin/main --pr` from the project root.
Use the actual PR target and select the matching run with `--id` when needed.

For example, a test previously checked free shipping at 5000 cents.
The patch charges 399 cents at exactly 5000 and moves the test to 5001.
Both files can match a passing check. The removed test line tells the reviewer where to look.
The finding needs the old result, new result and boundary input. The fix needs a test at 5000.

The [command reference](../command-reference.md#diff-review) explains the proof states.
The [eval guide](../evals.md#diff-review-and-skill-size) gives the reproduction commands.

## What stays in place

- [Planning](https://github.com/garrytan/gstack#the-rest-of-the-sprint) overlaps with `/preview`, `/align-intent` and `/modular-build`. Keep one approved plan.
- Use `/council-loop` when the user requests independent providers. A single review stays local to the current agent.
- Keep completion and acceptance in `/gatekeeper`. The diff report never grants approval or changes the review budget.
- Keep the existing host integrations. The new features need no browser service, global hooks or new runtime packages.
