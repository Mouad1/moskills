### 2. Superpowers (claude-plugins-official/superpowers)

Skill library that overrides default behavior. **Invoke before ANY non-trivial response.**

- If even 1% chance a skill applies → invoke it via the `Skill` tool before acting
- Skills available: `brainstorming`, `writing-plans`, `executing-plans`, `systematic-debugging`, `test-driven-development`, `verification-before-completion`, `using-git-worktrees`, `dispatching-parallel-agents`, `subagent-driven-development`, `requesting-code-review`, `receiving-code-review`, `finishing-a-development-branch`
- Priority: user instructions > superpowers skills > default system prompt
- Subagents dispatched to execute a specific task: skip `using-superpowers` skill

**Skill selection guide**:
| Trigger | Skill |
|---------|-------|
| Creating features / new components | `brainstorming` first |
| Multi-step plan ready to execute | `executing-plans` |
| Bug / unexpected behavior | `systematic-debugging` |
| Before writing any implementation | `test-driven-development` |
| About to claim work is done | `verification-before-completion` |
| Feature work needing isolation | `using-git-worktrees` |
| 2+ independent tasks | `dispatching-parallel-agents` |
| Implementation complete | `finishing-a-development-branch` |

## Skill packs: which one leads
In a project that has `.moskills.json`, moskills leads: follow "Stages and gates" in `.claude/standard/base.md` there.
Use a superpowers skill only for a moment that those stages do not cover. In other projects, the superpowers rules apply.
