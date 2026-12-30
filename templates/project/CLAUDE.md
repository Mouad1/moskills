# Project workflow

Describe work in ordinary language. Apply relevant workflow capabilities automatically; no command names or template setup are required from the user.

<!-- moskills:begin (managed imports - do not edit inside markers) -->
Skill routing: in this project the moskills standard chooses the skill for each stage of work (idea, plan, build, bug, done, pause). The driver is `"driver"` in `.moskills.json`; with no such line it is `moskills`. When the driver is `moskills`, use the moskills skills, also when another skill pack says to use its own skills first.
@.claude/standard/base.md
@.claude/standard/session-protocol.md
<!-- moskills:end -->

## Project context

This section belongs to the project and may be edited by its maintainers. On the first session, derive the project purpose, stack, package manager, and available dev/test/build commands from repository files and existing documentation. Record useful findings here with their source. Keep absent or ambiguous facts **unknown**; do not invent commands or install tools to fill gaps.

Read existing project instructions and constraints before implementation. Ask only about consequential missing requirements that block the requested work. Routine discovered context needs no approval.

## Context sources

- `.claude/STATE.md`: agreed scope, dependency order, gate evidence, blockers, exact next action.
- `tasks/todo.md`: checkable plan, Finished, Still not done, and review results.
- `tasks/lessons.md`: preventive rules from prior corrections and confirmed causes.
- `docs/prd.md`: why the product exists, for whom, measurable goals, non-goals.
- `docs/rules.md`: business rules with measurable expectations and the checks that prove them.
- `docs/roadmap.md`: when present, the ordered steps, the state of each one, and what comes next.
- Existing manifests, scripts, and architecture documentation: actual stack, commands, and boundaries.

Create or update documentation only when needed for the task. Preserve project-owned instructions outside the managed imports when syncing moskills.
