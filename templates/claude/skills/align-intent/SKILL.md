---
name: align-intent
description: "Makes a request checkable before coding: restates the outcome, asks at most five questions, and writes the inputs, outputs, success criteria and non-goals. Use when requirements, scope or success criteria are unclear, or when the user wants to agree on what to build before a new feature starts, even if the user does not say align."
---

# Align Intent

Primary goal: Ensure agreement before coding.

## Steps

1. Restate the requested outcome in simple language.
2. Ask at most five targeted questions.
3. Prefer multiple-choice questions when practical.
4. Stop asking when intent, constraints, success criteria, and non-goals are clear.
   If the user answers "you decide", write the answers yourself, label the
   logic model `Self-authored under delegation`, and do not ask again.
5. Write the logic model.
6. For non-trivial work with success criteria that a command can check, use the rules in `docs/rules.md`:
   - Find the rules that this work must prove. When a success criterion has no rule, propose a draft row and ask the user to accept it.
   - Name one domain-critical **Must not break** rule in `docs/rules.md` with its verification check.
   - Start a run once: `run-state init --goal "<goal>" --scope <files> --tasks "<t1>,<t2>" --rules <BR-001,BR-002>`. Skip this when a run exists.
   - Link each task to the rules it proves: `run-state link --task <id> --rules <ids>`.
   - When tasks touch different files, give each task its own files: `run-state scope --task <id> --files <a.js,b.js>`. Then an edit for one task does not make the proof of another task stale.
7. Record it in `.claude/STATE.md` under `Current run` (Request / agreed outcome, Acceptance criteria / exclusions, Constraints). Do not add a separate intent heading.

## Logic Model

```text
Input:
Action:
Output:
Success:
Non-goals:
Risks:
```

## Rules

- Do not start coding during this workflow.
- Do not ask broad questions when a targeted question would work.
- Use clear English.