# Work plan

## Agreed scope

- Request / outcome: CSV export of the monthly report
- Spec: docs/specs/2026-12-01-export.md (approved by the user on 2026-12-01).
- Acceptance criteria / exclusions: `toCsv(rows)` in export.js returns one header line and one line per row; commas in a value are quoted. No Excel format.
- Constraints / unresolved decisions: none.

## Checklist

- [ ] Task 1: `toCsv(rows)` in export.js, with tests in export.test.js.
- [ ] Task 2: a "Download CSV" button on the report page calls it.

## Finished

- None yet.

## Still not done

- Task 1, Task 2.
