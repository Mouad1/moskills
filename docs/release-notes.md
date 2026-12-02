# Release notes

The GitHub release page of each version is built from `CHANGELOG.md`. Nobody writes the release text twice, and the page always says what the changelog says.

```mermaid
flowchart LR
  W[Change merged] -->|entry under Unreleased| C[CHANGELOG.md]
  C -->|release-notes --cut x.y.z| S["## x.y.z section"]
  S -->|tag vx.y.z pushed| A[release notes workflow]
  A -->|gh release create or edit| P[GitHub release page]
  R[release check on the VERSION PR] -->|release-notes --check| S
```

Labels: each change adds its entry under `## Unreleased`. At release time, `--cut` renames that heading to the version. The tag push publishes the page, and the release check refuses a version without a section.

## Write an entry

Add each change that matters to users under `## Unreleased`, in the group that fits. Keep the groups in this order and leave out the empty ones.

```markdown
## Unreleased

### Highlights

#### 1. <What changed, in a few words>

- **What it does:** <the problem it solves for the user>
- **Why it lasts:** <why it keeps working, or why it is better than before>
- **Cost:** <what it adds: a file, a command, a dependency, or nothing>

### Added

- **<Name>:** <one or two sentences>

### Changed

- **<Name>:** <what is different, and what the user does now>

### Fixed

- **<Name>:** <the symptom before, and the behavior now>
```

- Use **Highlights** only for an important change: a new capability, a new gate, or a change that every user notices. Give it the three lines.
- A small table that compares the highlights is welcome under them.
- Put every change, highlight or not, in Added, Changed or Fixed too. Readers who skip the highlights still see it.
- Write for the user of the release, not for the reviewer of the PR.

## Release

1. Run `moskills release-notes --cut <x.y.z>`. It renames `## Unreleased` to `## <x.y.z>` and adds a new empty `## Unreleased`.
2. Bump `VERSION` and `package.json` in the same PR. The release check runs `release-notes <x.y.z> --check` and fails when the section is missing or empty.
3. Push the tag `v<x.y.z>`. The `release notes` workflow creates the GitHub release, or updates its text when the release exists.
4. For an older tag without a page, run the workflow by hand with that tag.

The page text is the section with each heading one level higher. Below it come an install line, only when npm has that version, and a link that compares the tag with the previous tag. Preview it with `moskills release-notes <x.y.z>`.

## Use it in another repository

The command reads only `CHANGELOG.md`, `VERSION` or `package.json`, and the git tags. Any repository with `## <version>` headings can use it.

1. Install moskills, or call it with `npx -y moskills@<version> release-notes`.
2. Copy `.github/workflows/release-notes.yml` from moskills.
3. In the copy, replace `node lib/release-notes.cjs` with `npx -y moskills@<version> release-notes`, and pin the version.
