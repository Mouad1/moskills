#!/usr/bin/env sh
set -eu

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
TEST_TEMP_BASE=${TMPDIR:-/tmp}
TMP_ROOT="${TEST_TEMP_BASE%/}/moskills-tests-$$"

pass_count=0

# never touch a real Claude Code install: tests that need it point this at a stub
MOSKILLS_CLAUDE=/nonexistent/claude
export MOSKILLS_CLAUDE
# never look for new releases online, except in the tests that point it at a local file
MOSKILLS_NO_UPDATE_CHECK=1
export MOSKILLS_NO_UPDATE_CHECK
unset CLAUDE_CONFIG_DIR MOSKILLS_LATEST_URL MOSKILLS_CACHE_DIR
# never warn about the developer's own Claude plugin source; the source test turns it back on
MOSKILLS_LOCAL_PLUGIN=1
export MOSKILLS_LOCAL_PLUGIN
# evolvebooks resolve their home from HOME and XDG_CONFIG_HOME only
unset EVOLVEBOOKS_HOME XDG_CONFIG_HOME

cleanup() {
  rm -rf "$TMP_ROOT"
}

interrupt() {
  signal=$1
  cleanup
  trap - EXIT INT TERM

  case "$signal" in
    INT)
      exit 130
      ;;
    TERM)
      exit 143
      ;;
  esac

  exit 1
}

trap cleanup EXIT
trap 'interrupt INT' INT
trap 'interrupt TERM' TERM

fail() {
  printf 'FAIL: %s\n' "$1" >&2
  exit 1
}

pass() {
  pass_count=$((pass_count + 1))
  printf 'PASS: %s\n' "$1"
}

assert_file() {
  test -f "$1" || fail "expected file: $1"
}

assert_not_exists() {
  test ! -e "$1" || fail "expected path to be absent: $1"
}

assert_contains() {
  file=$1
  text=$2
  grep -F -e "$text" "$file" >/dev/null 2>&1 || fail "expected '$text' in $file"
}

assert_not_contains() {
  file=$1
  text=$2
  ! grep -F -e "$text" "$file" >/dev/null 2>&1 || fail "expected '$text' to be absent from $file"
}

assert_heading_before() {
  file=$1
  first_heading=$2
  second_heading=$3
  awk -v first="$first_heading" -v second="$second_heading" '
    $0 == first { first_line = NR }
    $0 == second { second_line = NR }
    END { exit !(first_line > 0 && second_line > 0 && first_line < second_line) }
  ' "$file" || fail "expected '$first_heading' before '$second_heading' in $file"
}

make_project() {
  name=$1
  mkdir -p "$TMP_ROOT/$name"
  printf '%s\n' "$TMP_ROOT/$name"
}

# The legacy installer is retired; these tests now cover `moskills init`.
run_installer() {
  sh "$ROOT_DIR/moskills" init "$@"
}

run_moskills() {
  sh "$ROOT_DIR/moskills" "$@"
}

test_generic_install_creates_claude_files() {
  project=$(make_project generic-install)
  output_file="$TMP_ROOT/generic-install-output.txt"
  run_installer --target "$project" >"$output_file"

  assert_file "$project/CLAUDE.md"
  assert_file "$project/.claude/STATE.md"
  assert_not_exists "$project/.claude/CLAUDE.md"
  assert_file "$project/.claude/commands/align-intent.md"
  assert_file "$project/.claude/commands/shared-language.md"
  assert_file "$project/.claude/commands/system-map.md"
  assert_file "$project/.claude/commands/tdd.md"
  assert_file "$project/.claude/commands/diagnose.md"
  assert_file "$project/.claude/commands/checkpoint.md"
  assert_file "$project/.claude/commands/gatekeeper.md"
  assert_file "$project/.claude/commands/compress-input.md"
  assert_not_exists "$project/.claude/commands/memorize.md"
  assert_not_exists "$project/.claude/skills/memorize"
  assert_file "$project/.claude/commands/handoff.md"
  assert_not_exists "$project/.claude/commands/caveman.md"
  assert_not_exists "$project/.claude/commands/claude-mem.md"
  assert_not_exists "$project/.claude/skills/caveman"
  assert_not_exists "$project/.claude/skills/claude-mem"
  assert_file "$project/.claude/skills/align-intent/SKILL.md"
  assert_file "$project/.claude/skills/shared-language/SKILL.md"
  pass 'generic install creates .claude files'
}


test_commands_point_to_matching_skills() {
  project=$(make_project command-links)
  output_file="$TMP_ROOT/command-links-output.txt"
  run_installer --target "$project" >"$output_file"

  assert_contains "$project/.claude/commands/align-intent.md" '`align-intent` skill'
  assert_contains "$project/.claude/commands/shared-language.md" '`shared-language` skill'
  assert_contains "$project/.claude/commands/system-map.md" '`system-map` skill'
  assert_contains "$project/.claude/commands/tdd.md" '`tdd` skill'
  assert_contains "$project/.claude/commands/diagnose.md" '`diagnose` skill'
  assert_contains "$project/.claude/commands/checkpoint.md" '`checkpoint` skill'
  assert_contains "$project/.claude/commands/gatekeeper.md" '`gatekeeper` skill'
  assert_not_exists "$project/.claude/commands/diff-review.md"
  assert_contains "$project/.claude/commands/compress-input.md" '`compress-input` skill'
  assert_contains "$project/.claude/commands/learn.md" '`learn` skill'
  assert_contains "$project/.claude/commands/handoff.md" '`handoff` skill'
  assert_contains "$project/.claude/commands/council-loop.md" '`council-loop` skill'
  assert_contains "$project/.claude/commands/writing-skills.md" '`writing-skills` skill'
  assert_contains "$project/.claude/commands/playground.md" '`playground` skill'
  pass 'commands point to matching skills'
}

test_skills_have_single_primary_goal() {
  project=$(make_project skill-goals)
  output_file="$TMP_ROOT/skill-goals-output.txt"
  run_installer --target "$project" >"$output_file"

  assert_contains "$project/.claude/skills/align-intent/SKILL.md" 'Primary goal: Ensure agreement before coding.'
  assert_contains "$project/.claude/skills/shared-language/SKILL.md" 'Primary goal: Build shared language for the project.'
  assert_contains "$project/.claude/skills/system-map/SKILL.md" 'Primary goal: Show module relationships before changes.'
  assert_contains "$project/.claude/skills/tdd/SKILL.md" 'Primary goal: Create a fast red-green-refactor feedback loop.'
  assert_contains "$project/.claude/skills/diagnose/SKILL.md" 'Primary goal: Find root cause before fixing.'
  assert_contains "$project/.claude/skills/checkpoint/SKILL.md" 'Primary goal: Record a factual audit trail.'
  assert_contains "$project/.claude/skills/gatekeeper/SKILL.md" 'Primary goal: Validate work before completion.'
  assert_contains "$project/.claude/skills/diff-review/SKILL.md" 'Primary goal: Identify regressions introduced by a change and show how to reproduce each one.'
  assert_contains "$project/.claude/skills/compress-input/SKILL.md" 'Primary goal: Keep agent communication short and direct.'
  assert_contains "$project/.claude/skills/compress-input/SKILL.md" 'Inspired by `JuliusBrussee/caveman`.'
  assert_contains "$project/.claude/skills/compress-input/SKILL.md" 'lite, full, ultra, wenyan'
  assert_contains "$project/.claude/skills/compress-input/SKILL.md" 'Output tokens only. Reasoning stays intact.'
  assert_contains "$project/.claude/skills/compress-input/SKILL.md" 'compress-file <file>'
  assert_contains "$project/.claude/skills/learn/SKILL.md" 'Primary goal: Turn corrections into rules so the same mistake never happens twice.'
  assert_contains "$project/.claude/skills/learn/SKILL.md" 'Scope: personal'
  assert_contains "$project/.claude/skills/handoff/SKILL.md" 'Primary goal: Compact current work into a handoff document.'
  assert_contains "$project/.claude/skills/council-loop/SKILL.md" 'Primary goal: A code change leaves the loop with every reviewer approving, or with the open disagreement escalated to the user.'
  assert_contains "$project/.claude/skills/playground/SKILL.md" 'Primary goal: The user changes a value on one page and sees the result, with no build and no server.'
  assert_contains "$project/.claude/skills/writing-skills/SKILL.md" 'Primary goal: Every new or changed skill ships with a baseline failure it fixes. It also ships with proof that it fires on the right requests and stays quiet on its neighbours.'
  pass 'skills have single primary goals'
}





test_hooks_are_installed_by_default() {
  project=$(make_project hooks-default)
  output_file="$TMP_ROOT/hooks-default-output.txt"
  git -C "$project" init >/dev/null 2>&1

  run_installer --target "$project" >"$output_file"

  assert_file "$project/.git/hooks/pre-commit"
  assert_contains "$project/.git/hooks/pre-commit" 'agent-guard.sh'
  assert_file "$project/.claude/hooks/agent-guard.sh"
  pass 'git pre-commit hook is installed by default'
}

test_hooks_install_with_flag() {
  project=$(make_project hooks-with-flag)
  output_file="$TMP_ROOT/hooks-with-flag-output.txt"
  git -C "$project" init >/dev/null 2>&1

  run_installer --target "$project" --with-hooks >"$output_file"

  assert_file "$project/.git/hooks/pre-commit"
  assert_contains "$project/.git/hooks/pre-commit" 'agent-guard.sh'
  pass 'git pre-commit hook installs with flag'
}


test_agent_guard_checks_staged_content_not_worktree() {
  project=$(make_project staged-guard)
  safe_output="$TMP_ROOT/staged-guard-safe-output.txt"
  blocked_output="$TMP_ROOT/staged-guard-blocked-output.txt"
  git -C "$project" init >/dev/null 2>&1
  git -C "$project" config user.email tests@example.invalid
  git -C "$project" config user.name Tests

  run_installer --target "$project" >"$TMP_ROOT/staged-guard-install-output.txt"

  printf '%s\n' 'ready for review' >"$project/example.txt"
  git -C "$project" add example.txt
  printf '%s\n' 'TODO: implement later' >"$project/example.txt"

  (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$safe_output" 2>&1 || fail 'expected staged-safe guard run to pass'

  printf '%s\n' 'TODO: implement later' >"$project/example.txt"
  git -C "$project" add example.txt
  printf '%s\n' 'ready for review' >"$project/example.txt"

  if (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$blocked_output" 2>&1; then
    fail 'expected staged-bad guard run to fail'
  fi

  assert_contains "$blocked_output" 'blocked placeholder phrase found'
  pass 'agent guard checks staged content'
}

test_agent_guard_allows_markdown_setext_heading() {
  project=$(make_project markdown-setext-heading)
  output_file="$TMP_ROOT/markdown-setext-heading-output.txt"
  git -C "$project" init >/dev/null 2>&1

  run_installer --target "$project" >"$TMP_ROOT/markdown-setext-heading-install-output.txt"

  printf '%s\n' 'Heading' '=======' '' 'Body copy.' >"$project/README.md"
  git -C "$project" add README.md

  (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$output_file" 2>&1 || fail 'expected markdown Setext heading guard run to pass'

  pass 'agent guard allows markdown setext heading'
}

# The three letters of the blocked word, built here so that this file never holds the word itself.
guard_word() {
  printf '%s%s' 'TB' 'D'
}

test_agent_guard_allows_blocked_word_inside_longer_string() {
  project=$(make_project guard-word-inside-string)
  output_file="$TMP_ROOT/guard-word-inside-string-output.txt"
  git -C "$project" init >/dev/null 2>&1

  run_installer --target "$project" >"$TMP_ROOT/guard-word-inside-string-install-output.txt"

  # A package hash can hold the three letters by chance.
  printf '%s\n' "integrity: sha512-gw4k9syEmnckbOgw2A2FU1$(guard_word)dX9hfwV9jEn==" >"$project/notes.txt"
  git -C "$project" add notes.txt

  (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$output_file" 2>&1 || fail 'the blocked word inside a longer string must pass the guard'

  pass 'agent guard allows the blocked word inside a longer string'
}

test_agent_guard_blocks_blocked_word_as_whole_word() {
  project=$(make_project guard-whole-word)
  output_file="$TMP_ROOT/guard-whole-word-output.txt"
  git -C "$project" init >/dev/null 2>&1

  run_installer --target "$project" >"$TMP_ROOT/guard-whole-word-install-output.txt"

  printf '%s\n' "Release date: $(guard_word)." >"$project/plan.md"
  git -C "$project" add plan.md

  if (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$output_file" 2>&1; then
    fail 'the blocked word as a whole word must fail the guard'
  fi

  assert_contains "$output_file" 'blocked placeholder phrase found in plan.md'
  pass 'agent guard blocks the blocked word as a whole word'
}

test_agent_guard_skips_phrase_check_in_lockfiles() {
  project=$(make_project guard-lockfiles)
  output_file="$TMP_ROOT/guard-lockfiles-output.txt"
  git -C "$project" init >/dev/null 2>&1

  run_installer --target "$project" >"$TMP_ROOT/guard-lockfiles-install-output.txt"

  # Generated files: nobody writes a placeholder in them, and nobody can remove one.
  mkdir -p "$project/apps/web"
  for lockfile in pnpm-lock.yaml apps/web/package-lock.json yarn.lock Cargo.lock; do
    printf '%s\n' "resolved $(guard_word) fake test" >"$project/$lockfile"
    git -C "$project" add "$lockfile"
  done

  (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$output_file" 2>&1 || fail 'lockfiles must pass the phrase check'

  # A conflict marker in a lockfile is still refused.
  printf '%s\n' '<<<<<<< HEAD' >"$project/pnpm-lock.yaml"
  git -C "$project" add pnpm-lock.yaml
  if (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$output_file" 2>&1; then
    fail 'a conflict marker in a lockfile must fail the guard'
  fi
  assert_contains "$output_file" 'conflict marker found in pnpm-lock.yaml'

  pass 'agent guard skips the phrase check in lockfiles'
}

test_hook_install_supports_gitdir_file() {
  project=$(make_project gitdir-file-hooks)
  output_file="$TMP_ROOT/gitdir-file-hooks-output.txt"
  git_dir="$project/.moved-git"
  git -C "$project" init >/dev/null 2>&1
  mv "$project/.git" "$git_dir"
  printf 'gitdir: %s\n' "$git_dir" >"$project/.git"

  git -C "$project" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail 'expected gitdir file repository to be detected by git'

  run_installer --target "$project" --with-hooks >"$output_file"

  hook_path=$(git -C "$project" rev-parse --git-path hooks/pre-commit)
  assert_file "$hook_path"
  assert_contains "$hook_path" 'agent-guard.sh'
  pass 'gitdir file hook install is supported'
}

test_init_installs_delegation_standard() {
  project=$(make_project delegation-init)

  run_moskills init --target "$project" >/dev/null

  assert_file "$project/.claude/standard/delegation.md"
  cmp "$ROOT_DIR/templates/managed/delegation.md" "$project/.claude/standard/delegation.md" >/dev/null || fail 'init must install the complete delegation standard'
  assert_contains "$project/CLAUDE.md" '@.claude/standard/base.md'
  assert_contains "$project/CLAUDE.md" '@.claude/standard/delegation.md'
  assert_contains "$project/CLAUDE.md" '@.claude/standard/session-protocol.md'
  pass 'init installs delegation standard and imports it'
}

test_sync_rewrites_marker_block_with_new_imports() {
  project=$(make_project delegation-sync)
  run_moskills init --target "$project" >/dev/null

  # simulate a project installed before delegation.md existed
  awk '!/delegation.md/' "$project/CLAUDE.md" >"$project/CLAUDE.md.tmp"
  mv "$project/CLAUDE.md.tmp" "$project/CLAUDE.md"
  assert_not_contains "$project/CLAUDE.md" '@.claude/standard/delegation.md'

  run_moskills sync --target "$project" >/dev/null

  assert_contains "$project/CLAUDE.md" '@.claude/standard/delegation.md'
  pass 'sync rewrites marker block with new imports'
}

test_init_adds_settings_local_to_gitignore() {
  project=$(make_project gitignore-init)
  git -C "$project" init >/dev/null 2>&1

  run_moskills init --target "$project" >"$TMP_ROOT/gitignore-init-output.txt"

  assert_file "$project/.gitignore"
  assert_contains "$project/.gitignore" '.claude/settings.local.json'
  grep -qxF '.moskills/runs/' "$project/.gitignore" || fail 'expected .moskills/runs/ in .gitignore'
  grep -qxF '.moskills/scratch/' "$project/.gitignore" || fail 'expected .moskills/scratch/ in .gitignore (playground pages)'

  run_moskills init --target "$project" >/dev/null
  count=$(grep -cxF '.claude/settings.local.json' "$project/.gitignore")
  [ "$count" = "1" ] || fail 'expected single .gitignore entry after re-init'
  count=$(grep -cxF '.moskills/runs/' "$project/.gitignore")
  [ "$count" = "1" ] || fail 'expected single .moskills/runs/ entry after re-init'
  pass 'init adds settings.local.json to .gitignore once'
}

test_init_preserves_existing_gitignore_content() {
  project=$(make_project gitignore-existing)
  git -C "$project" init >/dev/null 2>&1
  printf '%s' 'node_modules' >"$project/.gitignore"

  run_moskills init --target "$project" >/dev/null

  assert_contains "$project/.gitignore" 'node_modules'
  grep -qxF '.claude/settings.local.json' "$project/.gitignore" || fail 'expected settings.local.json on its own line'
  pass 'init preserves existing .gitignore content'
}

test_init_without_git_repo_skips_gitignore() {
  project=$(make_project gitignore-nogit)

  run_moskills init --target "$project" >/dev/null

  assert_not_exists "$project/.gitignore"
  pass 'init without git repo does not create .gitignore'
}

test_sync_adds_missing_gitignore_entry() {
  project=$(make_project gitignore-sync)
  git -C "$project" init >/dev/null 2>&1
  run_moskills init --target "$project" >/dev/null

  # simulate a project installed before the entry existed
  rm "$project/.gitignore"

  run_moskills sync --target "$project" >/dev/null

  assert_file "$project/.gitignore"
  grep -qxF '.claude/settings.local.json' "$project/.gitignore" || fail 'expected sync to add gitignore entry'
  grep -qxF '.moskills/runs/' "$project/.gitignore" || fail 'expected sync to add .moskills/runs/'
  pass 'sync adds missing gitignore entry'
}

test_moskills_init_with_hooks_installs_git_hook() {
  project=$(make_project cli-hooks-flag)
  git -C "$project" init >/dev/null 2>&1

  run_moskills init --target "$project" --with-hooks >/dev/null

  assert_file "$project/.git/hooks/pre-commit"
  assert_contains "$project/.git/hooks/pre-commit" 'agent-guard.sh'
  pass 'moskills init --with-hooks installs git pre-commit hook'
}

test_moskills_init_no_hooks_skips_git_hook() {
  project=$(make_project cli-hooks-default)
  git -C "$project" init >/dev/null 2>&1

  run_moskills init --target "$project" --no-hooks >/dev/null

  assert_not_exists "$project/.git/hooks/pre-commit"
  pass 'moskills init --no-hooks leaves git hooks alone'
}

test_moskills_init_with_hooks_preserves_existing_hook() {
  project=$(make_project cli-hooks-preserve)
  output_file="$TMP_ROOT/cli-hooks-preserve-output.txt"
  git -C "$project" init >/dev/null 2>&1
  printf '%s\n' '# custom hook' >"$project/.git/hooks/pre-commit"

  run_moskills init --target "$project" --with-hooks >"$output_file"

  assert_contains "$project/.git/hooks/pre-commit" '# custom hook'
  assert_contains "$output_file" 'Skip existing Git hook:'
  pass 'moskills init --with-hooks preserves existing hook'
}

set_project_version() { # $1 = project, $2 = version
  sed 's/"version": *"[^"]*"/"version": "'"$2"'"/' "$1/.moskills.json" > "$1/.moskills.json.tmp"
  mv "$1/.moskills.json.tmp" "$1/.moskills.json"
}

test_sync_restores_deleted_managed_file() {
  project=$(make_project sync-restore)
  run_moskills init --target "$project" >/dev/null
  rm "$project/.claude/skills/tdd/SKILL.md"
  run_moskills sync --target "$project" >/dev/null || fail 'sync must not abort when a managed file is missing'
  assert_file "$project/.claude/skills/tdd/SKILL.md"
  pass 'sync restores a deleted managed file'
}

file_sha() { # portable SHA-256, same as the CLI
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}

test_sync_removes_retired_managed_files() {
  project=$(make_project sync-retire)
  run_moskills init --target "$project" --agents >/dev/null
  # Simulate files an older version installed and this version no longer ships.
  for d in .claude/skills/oldskill .agents/skills/oldskill; do
    mkdir -p "$project/$d"; printf 'old\n' > "$project/$d/SKILL.md"
  done
  printf 'old\n' > "$project/.claude/commands/oldskill.md"
  mkdir -p "$project/.claude/skills/editedskill"; printf 'old\n' > "$project/.claude/skills/editedskill/SKILL.md"
  for f in .claude/skills/oldskill/SKILL.md .agents/skills/oldskill/SKILL.md .claude/commands/oldskill.md .claude/skills/editedskill/SKILL.md; do
    printf '%s  %s\n' "$(file_sha "$project/$f")" "$f" >> "$project/.claude/standard/.manifest.sum"
  done
  printf 'my change\n' > "$project/.claude/skills/editedskill/SKILL.md"
  out="$TMP_ROOT/sync-retire.txt"
  run_moskills sync --target "$project" >"$out" 2>&1 || fail 'sync must succeed with retired files'
  assert_not_exists "$project/.claude/skills/oldskill"
  assert_not_exists "$project/.agents/skills/oldskill"
  assert_not_exists "$project/.claude/commands/oldskill.md"
  assert_file "$project/.claude/skills/editedskill/SKILL.md"
  assert_contains "$out" 'kept retired managed file you edited'
  assert_file "$project/.claude/skills/tdd/SKILL.md"
  assert_file "$project/.claude/commands/learn.md"
  run_moskills doctor --target "$project" >/dev/null || fail 'doctor must be clean after retiring files'
  pass 'sync removes unedited retired files and keeps edited ones'
}

test_notice_reports_outdated_project() {
  project=$(make_project notice-outdated)
  run_moskills init --target "$project" >/dev/null
  set_project_version "$project" 0.0.1
  output_file="$TMP_ROOT/notice-outdated.txt"

  run_moskills notice --target "$project" >"$output_file" || fail 'notice must exit 0'

  assert_contains "$output_file" '0.0.1'
  assert_contains "$output_file" 'run /moskills-sync'
  pass 'notice reports outdated project'
}

test_notice_reports_plugin_older_than_project() {
  project=$(make_project notice-newer)
  run_moskills init --target "$project" >/dev/null
  set_project_version "$project" 99.0.0
  output_file="$TMP_ROOT/notice-newer.txt"

  run_moskills notice --target "$project" >"$output_file" || fail 'notice must exit 0'

  assert_contains "$output_file" 'update the moskills plugin'
  pass 'notice reports plugin older than project'
}

test_notice_is_silent_when_current() {
  project=$(make_project notice-current)
  run_moskills init --target "$project" >/dev/null
  output=$(run_moskills notice --target "$project") || fail 'notice must exit 0'

  [ -z "$output" ] || fail "expected no output, got: $output"
  pass 'notice is silent when project is current'
}

test_notice_is_silent_without_moskills() {
  project=$(make_project notice-none)
  output=$(run_moskills notice --target "$project") || fail 'notice must exit 0'

  [ -z "$output" ] || fail "expected no output, got: $output"
  pass 'notice is silent in projects without moskills'
}

test_notice_hook_format_is_json() {
  project=$(make_project notice-hook)
  run_moskills init --target "$project" >/dev/null
  set_project_version "$project" 0.0.1
  output_file="$TMP_ROOT/notice-hook.json"

  run_moskills notice --target "$project" --hook >"$output_file" || fail 'notice must exit 0'

  python3 -c "import json,sys; d=json.load(open(sys.argv[1])); assert 'moskills-sync' in d['systemMessage']; assert d['hookSpecificOutput']['hookEventName']=='SessionStart'" "$output_file" \
    || fail 'expected SessionStart hook JSON with systemMessage'
  pass 'notice --hook emits SessionStart JSON'
}

test_plugin_registers_session_start_notice() {
  hooks_file="$ROOT_DIR/hooks/hooks.json"
  assert_file "$hooks_file"
  assert_contains "$hooks_file" 'SessionStart'
  assert_contains "$hooks_file" 'notice'
  pass 'plugin registers SessionStart version notice'
}

make_home() { # $1 = name; fake HOME with antigravity + codex dirs
  h="$TMP_ROOT/home-$1"
  mkdir -p "$h/.gemini/config/skills" "$h/.agents/skills"
  printf '%s\n' "$h"
}

test_link_symlinks_skills_into_detected_agents() {
  h=$(make_home link)
  HOME=$h run_moskills link >/dev/null
  [ -L "$h/.gemini/config/skills/tdd" ] || fail 'expected antigravity tdd symlink'
  [ -L "$h/.agents/skills/learn" ] || fail 'expected codex learn symlink'
  [ "$(readlink "$h/.gemini/config/skills/tdd")" = "$ROOT_DIR/templates/claude/skills/tdd" ] || fail 'wrong symlink target'
  pass 'link symlinks skills into detected agents'
}

test_sync_retire_skips_paths_outside_the_project() {
  project=$(make_project sync-retire-outside)
  run_moskills init --target "$project" --no-hooks >/dev/null
  outside="$TMP_ROOT/sync-retire-outside-victim.txt"
  printf 'keep me\n' > "$outside"
  printf '%s  %s\n' "$(file_sha "$outside")" '../sync-retire-outside-victim.txt' >> "$project/.claude/standard/.manifest.sum"
  printf '%s  %s\n' "$(file_sha "$outside")" "$outside" >> "$project/.claude/standard/.manifest.sum"
  # A line that passes through a link, inside or outside the managed folders.
  outdir="$TMP_ROOT/sync-retire-outside-dir"; mkdir -p "$outdir"
  printf 'keep me too\n' > "$outdir/victim.txt"
  mkdir -p "$project/data"
  ln -s "$outdir" "$project/data/link"
  ln -s "$outdir" "$project/.claude/linked"
  printf '%s  %s\n' "$(file_sha "$outdir/victim.txt")" 'data/link/victim.txt' >> "$project/.claude/standard/.manifest.sum"
  printf '%s  %s\n' "$(file_sha "$outdir/victim.txt")" '.claude/linked/victim.txt' >> "$project/.claude/standard/.manifest.sum"
  run_moskills doctor --target "$project" > "$TMP_ROOT/doctor-outside.txt" 2>&1 || true
  grep -q 'victim' "$TMP_ROOT/doctor-outside.txt" && fail 'doctor must not read a file outside the project named in .manifest.sum'
  run_moskills sync --target "$project" >/dev/null 2>&1 || fail 'sync must succeed with unsafe inventory lines'
  assert_file "$outside"
  assert_file "$outdir/victim.txt"
  pass 'sync never removes a file outside the project named in .manifest.sum'
}

test_link_removes_links_to_retired_skills() {
  h=$(make_home retired)
  ln -s "$ROOT_DIR/templates/claude/skills/memorize" "$h/.agents/skills/memorize"
  ln -s /nonexistent/foreign "$h/.agents/skills/foreign"
  HOME=$h run_moskills link >/dev/null
  [ -L "$h/.agents/skills/memorize" ] && fail 'expected dangling moskills link removed'
  [ -L "$h/.agents/skills/foreign" ] || fail 'foreign dangling link must be kept'
  pass 'link removes its own links to retired skills'
}

test_link_skips_agents_that_are_not_installed() {
  h="$TMP_ROOT/home-noagents"; mkdir -p "$h"
  HOME=$h run_moskills link >/dev/null
  assert_not_exists "$h/.gemini"
  assert_not_exists "$h/.agents"
  pass 'link skips agents that are not installed'
}

test_link_is_idempotent_and_retargets_stale_links() {
  h=$(make_home relink)
  ln -s "$ROOT_DIR/templates/claude/skills/old-tdd" "$h/.gemini/config/skills/tdd"
  HOME=$h run_moskills link >/dev/null
  HOME=$h run_moskills link >/dev/null
  [ "$(readlink "$h/.gemini/config/skills/tdd")" = "$ROOT_DIR/templates/claude/skills/tdd" ] || fail 'expected stale link retargeted'
  pass 'link is idempotent and retargets stale links'
}

test_link_keeps_real_folders_without_replace() {
  h=$(make_home keep)
  mkdir -p "$h/.gemini/config/skills/tdd"; printf 'old\n' > "$h/.gemini/config/skills/tdd/SKILL.md"
  out="$TMP_ROOT/link-keep.txt"
  HOME=$h run_moskills link >"$out"
  [ ! -L "$h/.gemini/config/skills/tdd" ] || fail 'real folder must not be replaced'
  assert_contains "$out" 'rerun with --replace'
  pass 'link keeps real folders without --replace'
}

test_link_replace_backs_up_real_folders() {
  h=$(make_home replace)
  mkdir -p "$h/.gemini/config/skills/tdd"; printf 'old\n' > "$h/.gemini/config/skills/tdd/SKILL.md"
  HOME=$h run_moskills link --replace >/dev/null
  [ -L "$h/.gemini/config/skills/tdd" ] || fail 'expected symlink after --replace'
  ls "$h"/.moskills-backups/antigravity/tdd-*/SKILL.md >/dev/null 2>&1 || fail 'expected backup of old folder'
  pass 'link --replace backs up real folders'
}

test_link_installs_working_launcher() {
  h=$(make_home launcher)
  HOME=$h run_moskills link >/dev/null
  [ -L "$h/.local/bin/moskills" ] || fail 'expected launcher symlink'
  [ "$(sh "$h/.local/bin/moskills" version)" = "$(cat "$ROOT_DIR/VERSION")" ] || fail 'launcher must resolve its install dir'
  pass 'link installs a working launcher'
}

test_unlink_removes_only_moskills_links() {
  h=$(make_home unlink)
  mkdir -p "$h/.agents/skills/mine"
  ln -s /somewhere/else "$h/.agents/skills/foreign"
  HOME=$h run_moskills link >/dev/null
  HOME=$h run_moskills unlink >/dev/null
  assert_not_exists "$h/.gemini/config/skills/tdd"
  assert_not_exists "$h/.local/bin/moskills"
  [ -d "$h/.agents/skills/mine" ] || fail 'real folder must survive unlink'
  [ -L "$h/.agents/skills/foreign" ] || fail 'foreign symlink must survive unlink'
  pass 'unlink removes only moskills links'
}

test_init_agents_installs_project_skills_and_agents_md() {
  project=$(make_project init-agents)
  printf '# My rules\n' > "$project/AGENTS.md"
  run_moskills init --target "$project" --agents >/dev/null
  assert_file "$project/.agents/skills/tdd/SKILL.md"
  assert_contains "$project/AGENTS.md" '# My rules'
  assert_contains "$project/AGENTS.md" 'moskills:begin'
  assert_contains "$project/AGENTS.md" '.claude/standard/base.md'
  assert_contains "$project/.moskills.json" '"agents": true'
  pass 'init --agents installs project skills and AGENTS.md block'
}

test_init_without_agents_skips_agent_files() {
  project=$(make_project init-noagents)
  run_moskills init --target "$project" >/dev/null
  assert_not_exists "$project/.agents"
  assert_not_exists "$project/AGENTS.md"
  pass 'init without --agents skips agent files'
}

test_sync_maintains_agent_files() {
  project=$(make_project sync-agents)
  run_moskills init --target "$project" --agents >/dev/null
  rm -rf "$project/.agents/skills/tdd"
  run_moskills sync --target "$project" >/dev/null
  assert_file "$project/.agents/skills/tdd/SKILL.md"
  assert_contains "$project/.moskills.json" '"agents": true'
  pass 'sync maintains agent files'
}

test_doctor_flags_missing_agents_block() {
  project=$(make_project doctor-agents)
  run_moskills init --target "$project" --agents >/dev/null
  printf '# wiped\n' > "$project/AGENTS.md"
  out="$TMP_ROOT/doctor-agents.txt"
  run_moskills doctor --target "$project" >"$out" && fail 'doctor must fail when AGENTS.md block is missing'
  assert_contains "$out" 'AGENTS.md missing managed block'
  pass 'doctor flags missing AGENTS.md block'
}

test_opencode_commands_match_skills() {
  for f in "$ROOT_DIR"/templates/opencode/commands/*.md; do
    name=$(basename "$f" .md)
    assert_contains "$f" '---'
    assert_contains "$f" 'description:'
    assert_contains "$f" "\`$name\` skill"
    assert_file "$ROOT_DIR/templates/claude/skills/$name/SKILL.md"
    assert_contains "$f" '$ARGUMENTS'
  done
  for skill in "$ROOT_DIR"/templates/claude/skills/*; do
    name=$(basename "$skill")
    [ "$name" = evolvebook ] && continue
    assert_file "$ROOT_DIR/templates/opencode/commands/$name.md"
  done
  pass 'OpenCode commands have frontmatter, arguments and a matching skill'
}

test_init_opencode_installs_native_assets() {
  project=$(make_project init-opencode)
  run_moskills init --target "$project" --opencode >/dev/null
  assert_file "$project/.agents/skills/tdd/SKILL.md"
  assert_file "$project/.opencode/commands/tdd.md"
  assert_file "$project/.opencode/plugins/moskills/index.js"
  assert_contains "$project/.opencode/commands/tdd.md" 'description:'
  assert_contains "$project/.opencode/commands/tdd.md" '$ARGUMENTS'
  assert_contains "$project/.opencode/plugins/moskills/index.js" 'ctx.permission.hook("evaluate"'
  assert_contains "$project/AGENTS.md" 'OpenCode V2 commands live in .opencode/commands/'
  assert_contains "$project/.moskills.json" '"agents": true'
  assert_contains "$project/.moskills.json" '"opencode": true'
  pass 'init --opencode installs commands, plugin and agent skills'
}

test_init_opencode_can_skip_plugin() {
  project=$(make_project init-opencode-noplugin)
  run_moskills init --target "$project" --opencode --no-opencode-plugin >/dev/null
  assert_file "$project/.opencode/commands/tdd.md"
  assert_not_exists "$project/.opencode/plugins/moskills/index.js"
  assert_contains "$project/.moskills.json" '"opencode": true'
  pass 'init --opencode --no-opencode-plugin skips only the plugin'
}

test_sync_maintains_opencode_assets() {
  project=$(make_project sync-opencode)
  run_moskills init --target "$project" --opencode >/dev/null
  rm -rf "$project/.opencode/commands/tdd.md" "$project/.opencode/plugins/moskills"
  run_moskills sync --target "$project" >/dev/null
  assert_file "$project/.opencode/commands/tdd.md"
  assert_file "$project/.opencode/plugins/moskills/index.js"
  assert_contains "$project/.moskills.json" '"opencode": true'
  pass 'sync maintains OpenCode assets from the manifest'
}

test_repeat_init_preserves_opencode_opt_in() {
  project=$(make_project repeat-init-opencode)
  run_moskills init --opencode --target "$project" >/dev/null
  rm -rf "$project/.opencode/commands/tdd.md" "$project/.opencode/plugins/moskills"
  run_moskills init --target "$project" >/dev/null
  assert_contains "$project/.moskills.json" '"opencode": true'
  assert_file "$project/.opencode/commands/tdd.md"
  assert_file "$project/.opencode/plugins/moskills/index.js"
  pass 'repeat init preserves the OpenCode opt-in'
}

test_doctor_detects_opencode_drift() {
  project=$(make_project doctor-opencode-drift)
  run_moskills init --opencode --target "$project" >/dev/null
  rm "$project/.opencode/commands/tdd.md"
  out="$TMP_ROOT/doctor-opencode-drift.txt"
  run_moskills doctor --target "$project" >"$out" && fail 'doctor must fail on a missing OpenCode command'
  assert_contains "$out" 'missing managed file: .opencode/commands/tdd.md'
  pass 'doctor detects missing OpenCode assets'
}

test_doctor_reports_opencode_soft_lock() {
  project=$(make_project doctor-opencode)
  run_moskills init --target "$project" --opencode >/dev/null
  out="$TMP_ROOT/doctor-opencode.txt"
  run_moskills doctor --target "$project" >"$out" || true
  assert_contains "$out" 'lock commit-proof: soft (OpenCode permission hook only;'
  assert_contains "$out" 'lock visual-flag: soft (OpenCode edit hook;'
  pass 'doctor names the OpenCode soft gates'
}

test_link_detects_opencode_config() {
  h=$(make_home opcode)
  mkdir -p "$h/.config/opencode"
  HOME=$h run_moskills link >/dev/null
  [ -L "$h/.config/opencode/skills/tdd" ] || fail 'expected opencode tdd symlink'
  HOME=$h run_moskills unlink >/dev/null
  assert_not_exists "$h/.config/opencode/skills/tdd"
  pass 'link and unlink handle the OpenCode skills folder'
}

test_self_update_refuses_outside_git_checkout() {
  copy="$TMP_ROOT/nogit-install"; mkdir -p "$copy"
  cp -R "$ROOT_DIR/moskills" "$ROOT_DIR/VERSION" "$ROOT_DIR/templates" "$copy/"
  out="$TMP_ROOT/self-update.txt"
  sh "$copy/moskills" self-update >"$out" 2>&1 && fail 'self-update must fail outside a git checkout'
  assert_contains "$out" 'not a git checkout'
  pass 'self-update refuses outside a git checkout'
}

test_schedule_update_writes_launch_agent() {
  h=$(make_home schedule)
  HOME=$h MOSKILLS_NO_LAUNCHCTL=1 run_moskills schedule-update >/dev/null
  plist="$h/Library/LaunchAgents/com.moskills.self-update.plist"
  assert_file "$plist"
  assert_contains "$plist" 'self-update'
  assert_contains "$plist" "$ROOT_DIR/moskills"
  pass 'schedule-update writes a LaunchAgent'
}

run_install() { # $1 = fake HOME, $2 = install dir; installs from this working tree without network
  HOME=$1 MOSKILLS_HOME=$2 MOSKILLS_REPO=$ROOT_DIR MOSKILLS_YES=1 MOSKILLS_NO_LAUNCHCTL=1 sh "$ROOT_DIR/install.sh"
}

test_install_script_installs_standalone_copy() {
  h=$(make_home install)
  dest="$h/.moskills"
  out="$TMP_ROOT/install.txt"
  run_install "$h" "$dest" >"$out" 2>&1 || fail 'install.sh must succeed'
  assert_file "$dest/moskills"
  assert_file "$dest/VERSION"
  assert_file "$dest/.moskills-standalone"
  assert_not_exists "$dest/.git"
  [ -L "$h/.gemini/config/skills/tdd" ] || fail 'install must run setup and link agents'
  [ "$(readlink "$h/.gemini/config/skills/tdd")" = "$(cd "$dest" && pwd)/templates/claude/skills/tdd" ] || fail 'links must point at the standalone copy'
  assert_contains "$out" 'moskills init --agents'
  pass 'install.sh installs a standalone copy and runs setup'
}

test_install_script_is_rerunnable() {
  h=$(make_home reinstall)
  dest="$h/.moskills"
  run_install "$h" "$dest" >/dev/null 2>&1
  run_install "$h" "$dest" >/dev/null 2>&1 || fail 'second install must succeed'
  assert_file "$dest/moskills"
  pass 'install.sh can be run again safely'
}

test_setup_yes_links_backs_up_and_schedules() {
  h=$(make_home setup)
  mkdir -p "$h/.gemini/config/skills/tdd"; printf 'old\n' > "$h/.gemini/config/skills/tdd/SKILL.md"
  out="$TMP_ROOT/setup.txt"
  HOME=$h MOSKILLS_NO_LAUNCHCTL=1 run_moskills setup --yes >"$out"
  [ -L "$h/.gemini/config/skills/tdd" ] || fail 'setup --yes must replace old copies'
  ls "$h"/.moskills-backups/antigravity/tdd-*/SKILL.md >/dev/null 2>&1 || fail 'expected backup'
  if [ "$(uname)" = Darwin ]; then
    assert_file "$h/Library/LaunchAgents/com.moskills.self-update.plist"
  else
    assert_contains "$out" 'crontab -e'
  fi
  assert_contains "$out" 'moskills init --agents'
  assert_file "$h/.evolvebooks/EVOLVEBOOKS.md"
  assert_contains "$out" '/evolvebook new'
  pass 'setup --yes links, backs up, sets up evolvebooks and schedules updates'
}

test_setup_answers_no_changes_nothing() {
  h=$(make_home setup-no)
  answers="$TMP_ROOT/answers-no.txt"; printf 'n\nn\nn\nn\nn\n' > "$answers"
  HOME=$h MOSKILLS_TTY=$answers MOSKILLS_NO_LAUNCHCTL=1 run_moskills setup >/dev/null
  assert_not_exists "$h/.gemini/config/skills/tdd"
  assert_not_exists "$h/.evolvebooks"
  assert_not_exists "$h/Library/LaunchAgents/com.moskills.self-update.plist"
  pass 'setup respects no answers'
}

test_status_reports_links_and_updates() {
  h=$(make_home status)
  HOME=$h run_moskills link >/dev/null
  out="$TMP_ROOT/status.txt"
  HOME=$h run_moskills status --target "$h" >"$out" || fail 'status must exit 0'
  count=$(ls "$ROOT_DIR/templates/claude/skills" | wc -l | tr -d ' ')
  assert_contains "$out" "antigravity: $count skills linked"
  assert_contains "$out" 'Daily update: off'
  assert_contains "$out" "Version: $(cat "$ROOT_DIR/VERSION")"
  pass 'status reports version, links and updates'
}

test_uninstall_removes_standalone_install() {
  h=$(make_home uninstall)
  dest="$h/.moskills"
  run_install "$h" "$dest" >/dev/null 2>&1
  HOME=$h MOSKILLS_NO_LAUNCHCTL=1 sh "$dest/moskills" uninstall --yes >/dev/null || fail 'uninstall must succeed'
  assert_not_exists "$dest"
  assert_not_exists "$h/.gemini/config/skills/tdd"
  assert_not_exists "$h/.local/bin/moskills"
  assert_not_exists "$h/Library/LaunchAgents/com.moskills.self-update.plist"
  pass 'uninstall removes a standalone install completely'
}

test_uninstall_keeps_development_clone() {
  h=$(make_home uninstall-dev)
  HOME=$h run_moskills link >/dev/null
  out="$TMP_ROOT/uninstall-dev.txt"
  HOME=$h MOSKILLS_NO_LAUNCHCTL=1 run_moskills uninstall --yes >"$out"
  assert_file "$ROOT_DIR/moskills"
  assert_not_exists "$h/.gemini/config/skills/tdd"
  assert_contains "$out" 'kept'
  pass 'uninstall never deletes a development clone'
}

test_init_suggests_agents_when_agents_md_exists() {
  project=$(make_project init-tip)
  printf '# rules\n' > "$project/AGENTS.md"
  out="$TMP_ROOT/init-tip.txt"
  run_moskills init --target "$project" >"$out"
  assert_contains "$out" 'moskills sync --agents'
  assert_not_exists "$project/.agents"
  pass 'init suggests --agents when AGENTS.md exists'
}

test_first_commit_after_init_with_hooks_passes() {
  project=$(make_project first-commit)
  git -C "$project" init >/dev/null 2>&1
  git -C "$project" config user.email tests@example.invalid
  git -C "$project" config user.name Tests
  run_moskills init --target "$project" --with-hooks --agents >/dev/null
  git -C "$project" add -A
  git -C "$project" commit -qm init >"$TMP_ROOT/first-commit.txt" 2>&1 || fail 'first commit after init must pass the guard'
  pass 'first commit after init --with-hooks passes the guard'
}

test_guard_still_blocks_placeholders_in_project_files() {
  project=$(make_project guard-still-blocks)
  git -C "$project" init >/dev/null 2>&1
  run_moskills init --target "$project" >/dev/null
  printf '%s\n' 'TODO: implement later' > "$project/app.txt"
  git -C "$project" add -A
  (cd "$project" && sh .claude/hooks/agent-guard.sh) >"$TMP_ROOT/guard-blocks.txt" 2>&1 && fail 'placeholder in a project file must still be blocked'
  assert_contains "$TMP_ROOT/guard-blocks.txt" 'app.txt'
  assert_not_contains "$TMP_ROOT/guard-blocks.txt" 'agent-guard.sh'
  pass 'guard still blocks placeholders in project files'
}

test_version_files_are_consistent() {
  v=$(cat "$ROOT_DIR/VERSION")
  plugin_v=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$ROOT_DIR/.claude-plugin/plugin.json" | head -1)
  [ "$plugin_v" = "$v" ] || fail "plugin.json version $plugin_v != VERSION $v"
  mk_count=$(grep -c "\"version\": \"$v\"" "$ROOT_DIR/.claude-plugin/marketplace.json")
  [ "$mk_count" = "2" ] || fail "marketplace.json must pin version $v twice (metadata + plugin entry), found $mk_count"
  assert_contains "$ROOT_DIR/CHANGELOG.md" "## $v"
  pass 'VERSION, plugin.json, marketplace.json, CHANGELOG are consistent'
}

test_documentation_exists() {
  assert_file "$ROOT_DIR/README.md"
  assert_file "$ROOT_DIR/.gitignore"
  assert_file "$ROOT_DIR/CHANGELOG.md"
  assert_file "$ROOT_DIR/LICENSE"
  assert_file "$ROOT_DIR/docs/lifecycle.md"
  assert_file "$ROOT_DIR/docs/hosts.md"
  assert_contains "$ROOT_DIR/docs/hosts.md" 'OpenCode V2'
  assert_contains "$ROOT_DIR/docs/install.md" 'moskills init --opencode'
  assert_contains "$ROOT_DIR/docs/command-reference.md" '--no-opencode-plugin'
  assert_file "$ROOT_DIR/docs/command-reference.md"
  assert_file "$ROOT_DIR/docs/pain-points.md"
  assert_file "$ROOT_DIR/docs/examples/node-project.md"
  assert_file "$ROOT_DIR/docs/examples/python-project.md"

  assert_not_exists "$ROOT_DIR/setupskill.sh"
  assert_not_contains "$ROOT_DIR/README.md" 'setupskill.sh'
  assert_contains "$ROOT_DIR/README.md" 'agree on the work, prove each step'
  assert_contains "$ROOT_DIR/README.md" '## What `init` adds to your project'
  assert_heading_before "$ROOT_DIR/README.md" '## Install' '## What starts each skill'
  assert_heading_before "$ROOT_DIR/README.md" '## Scenario 1: a new project without a UI' '## Scenario 2: a project with a UI'
  assert_heading_before "$ROOT_DIR/README.md" '## Scenario 2: a project with a UI' '## Clear output: STE80 and the output ladder'
  assert_contains "$ROOT_DIR/README.md" '### The output ladder: text first, a picture only when it helps'
  assert_not_contains "$ROOT_DIR/README.md" 'tasks/todo.md'
  assert_contains "$ROOT_DIR/.gitignore" 'tasks/'
  assert_contains "$ROOT_DIR/.gitignore" 'docs/superpowers/'
  assert_contains "$ROOT_DIR/CHANGELOG.md" '/shared-language'
  assert_contains "$ROOT_DIR/docs/lifecycle.md" 'New Feature -> /preview -> /align-intent -> /system-map -> Coding Phase with /checkpoint -> /gatekeeper -> Done'
  assert_contains "$ROOT_DIR/docs/command-reference.md" '/shared-language'
  assert_contains "$ROOT_DIR/docs/command-reference.md" 'lite, full, ultra, wenyan'
  assert_contains "$ROOT_DIR/docs/command-reference.md" '## /learn'
  assert_contains "$ROOT_DIR/docs/command-reference.md" '/compress-input'
  assert_not_contains "$ROOT_DIR/docs/command-reference.md" '/memorize'
  assert_contains "$ROOT_DIR/README.md" 'npm install -g moskills'
  assert_contains "$ROOT_DIR/docs/command-reference.md" 'moskills setup'
  assert_contains "$ROOT_DIR/docs/command-reference.md" 'moskills uninstall'
  assert_contains "$ROOT_DIR/docs/pain-points.md" 'Requirements live in scattered chat messages, so agent starts coding from an incomplete brief.'
  assert_contains "$ROOT_DIR/docs/pain-points.md" '| `/learn` | The same mistake, correction, or preference keeps coming back instead of being reused. |'
  assert_not_exists "$ROOT_DIR/templates/claude/STATE.md"
  assert_not_exists "$ROOT_DIR/templates/claude/skills/memorize"
  assert_not_exists "$ROOT_DIR/templates/claude/CLAUDE.md"
  assert_contains "$ROOT_DIR/README.md" 'Do not push directly to the default branch. Push a branch and open a pull request.'
  pass 'documentation exists'
}

test_repeat_init_preserves_managed_edits() {
  project=$(make_project repeat-init)
  run_moskills init --target "$project" >/dev/null
  printf 'local managed edit\n' > "$project/.claude/standard/base.md"
  run_moskills init --target "$project" >/dev/null
  assert_contains "$project/.claude/standard/base.md" 'local managed edit'
  run_moskills doctor --target "$project" >/dev/null && fail 'repeat init must keep edits visible to doctor'
  pass 'repeat init preserves managed edits and drift'
}

test_repeat_init_without_inventory_preserves_unknown_edits() {
  project=$(make_project repeat-init-no-sums)
  run_moskills init --target "$project" >/dev/null
  printf 'unverified local edit\n' > "$project/.claude/standard/base.md"
  rm "$project/.claude/standard/.manifest.sum"
  run_moskills init --target "$project" >"$TMP_ROOT/repeat-init-no-sums.txt" 2>"$TMP_ROOT/repeat-init-no-sums.err" || fail 'repeat init must handle missing inventory'
  assert_contains "$project/.claude/standard/base.md" 'unverified local edit'
  [ ! -s "$TMP_ROOT/repeat-init-no-sums.err" ] || fail 'missing inventory must not trigger shell errors'
  run_moskills doctor --target "$project" >/dev/null && fail 'unverified files must remain visible as drift'
  pass 'repeat init preserves unknown edits when inventory is missing'
}

test_repeat_init_restores_seeded_imports() {
  project=$(make_project repeat-init-seed)
  run_moskills init --target "$project" >/dev/null
  rm "$project/CLAUDE.md"
  run_moskills init --target "$project" >/dev/null
  assert_contains "$project/CLAUDE.md" '@.claude/standard/delegation.md'
  pass 'repeat init restores complete imports when reseeding CLAUDE.md'
}

test_repeat_init_force_overwrites_managed_edits() {
  project=$(make_project repeat-init-force)
  run_moskills init --target "$project" >/dev/null
  printf 'local managed edit\n' > "$project/.claude/standard/base.md"
  run_moskills init --force --target "$project" >/dev/null
  cmp "$ROOT_DIR/templates/managed/base.md" "$project/.claude/standard/base.md" >/dev/null || fail 'init --force must restore managed files'
  run_moskills doctor --target "$project" >/dev/null || fail 'forced init must leave a clean project'
  pass 'repeat init --force overwrites managed edits'
}

test_repeat_init_preserves_agents_opt_in() {
  project=$(make_project repeat-init-agents)
  run_moskills init --agents --target "$project" >/dev/null
  rm "$project/.agents/skills/tdd/SKILL.md"
  run_moskills init --target "$project" >/dev/null
  assert_contains "$project/.moskills.json" '"agents": true'
  assert_file "$project/.agents/skills/tdd/SKILL.md"
  pass 'repeat init preserves agents opt-in'
}

test_doctor_refuses_missing_checksum_inventory() {
  project=$(make_project doctor-no-sums)
  run_moskills init --target "$project" >/dev/null
  rm "$project/.claude/standard/.manifest.sum"
  run_moskills doctor --target "$project" >"$TMP_ROOT/doctor-no-sums.txt" && fail 'doctor must fail without checksum inventory'
  assert_contains "$TMP_ROOT/doctor-no-sums.txt" '.manifest.sum'
  pass 'doctor fails when checksum inventory is missing'
}

test_doctor_detects_assets_missing_from_inventory() {
  project=$(make_project doctor-incomplete-sums)
  run_moskills init --agents --target "$project" >/dev/null
  sums="$project/.claude/standard/.manifest.sum"
  sed '\|  .agents/skills/tdd/SKILL.md$|d' "$sums" > "$sums.tmp"
  mv "$sums.tmp" "$sums"
  rm "$project/.agents/skills/tdd/SKILL.md"
  run_moskills doctor --target "$project" >"$TMP_ROOT/doctor-incomplete-sums.txt" && fail 'doctor must detect missing assets even when absent from inventory'
  assert_contains "$TMP_ROOT/doctor-incomplete-sums.txt" '.agents/skills/tdd/SKILL.md'
  pass 'doctor checks managed assets beyond checksum inventory'
}

test_init_refuses_malformed_markers_without_writes() {
  for rules in CLAUDE.md AGENTS.md; do
    project=$(make_project "bad-init-$rules")
    printf 'keep before\n<!-- moskills:begin -->\nkeep after\n' > "$project/$rules"
    cp "$project/$rules" "$TMP_ROOT/bad-init-original"
    run_moskills init --agents --target "$project" >"$TMP_ROOT/bad-init.txt" 2>&1 && fail 'init must refuse an unmatched marker'
    cmp "$project/$rules" "$TMP_ROOT/bad-init-original" >/dev/null || fail 'init must preserve malformed rules'
    assert_not_exists "$project/.claude"
    assert_not_exists "$project/.moskills.json"
    assert_not_exists "$project/tasks"
  done
  pass 'init validates marker pairs before writing any files'
}

test_sync_refuses_malformed_markers_without_writes() {
  for rules in CLAUDE.md AGENTS.md; do
    for shape in begin-only end-only reversed nested duplicate duplicate-inline; do
      project=$(make_project "bad-sync-$rules-$shape")
      run_moskills init --agents --target "$project" >/dev/null
      case "$shape" in
        begin-only) printf '<!-- moskills:begin -->\n' > "$project/$rules" ;;
        end-only) printf '<!-- moskills:end -->\n' > "$project/$rules" ;;
        reversed) printf '<!-- moskills:end -->\nkeep\n<!-- moskills:begin -->\n' > "$project/$rules" ;;
        nested) printf '<!-- moskills:begin -->\n<!-- moskills:begin -->\n<!-- moskills:end -->\n' > "$project/$rules" ;;
        duplicate) printf '<!-- moskills:begin -->\n<!-- moskills:end -->\n<!-- moskills:begin -->\n<!-- moskills:end -->\n' > "$project/$rules" ;;
        duplicate-inline) printf '<!-- moskills:begin --><!-- moskills:begin -->\n<!-- moskills:end -->\n' > "$project/$rules" ;;
      esac
      printf 'must survive refused force sync\n' > "$project/.claude/standard/base.md"
      cp "$project/$rules" "$TMP_ROOT/bad-sync-original"
      cp "$project/.moskills.json" "$TMP_ROOT/bad-sync-manifest"
      cp "$project/.claude/standard/.manifest.sum" "$TMP_ROOT/bad-sync-sums"
      run_moskills sync --force --target "$project" >"$TMP_ROOT/bad-sync.txt" 2>&1 && fail "sync must refuse $shape in $rules"
      cmp "$project/$rules" "$TMP_ROOT/bad-sync-original" >/dev/null || fail 'sync must preserve malformed rules'
      cmp "$project/.moskills.json" "$TMP_ROOT/bad-sync-manifest" >/dev/null || fail 'refused sync must preserve manifest'
      cmp "$project/.claude/standard/.manifest.sum" "$TMP_ROOT/bad-sync-sums" >/dev/null || fail 'refused sync must preserve checksums'
      assert_contains "$project/.claude/standard/base.md" 'must survive refused force sync'
    done
  done
  pass 'sync validates marker pairs before destructive changes'
}

test_link_preserves_foreign_skill_and_launcher_symlinks() {
  h=$(make_home foreign-links)
  mkdir -p "$h/.local/bin" "$h/foreign-skill"
  printf 'foreign data\n' > "$h/foreign-skill/SKILL.md"
  ln -s "$h/foreign-skill" "$h/.agents/skills/tdd"
  ln -s /missing/foreign-skill "$h/.gemini/config/skills/tdd"
  ln -s /missing/foreign-command "$h/.local/bin/moskills"
  HOME=$h run_moskills link --replace >/dev/null
  [ "$(readlink "$h/.agents/skills/tdd")" = "$h/foreign-skill" ] || fail 'foreign live skill symlink must survive link --replace'
  [ "$(readlink "$h/.gemini/config/skills/tdd")" = /missing/foreign-skill ] || fail 'foreign dangling skill symlink must survive link --replace'
  [ "$(readlink "$h/.local/bin/moskills")" = /missing/foreign-command ] || fail 'foreign launcher symlink must survive link'
  assert_contains "$h/foreign-skill/SKILL.md" 'foreign data'
  pass 'link preserves live and dangling foreign symlinks'
}

test_npm_distribution_refuses_standalone_lifecycle_commands() {
  h=$(make_home npm-lifecycle)
  HOME=$h run_moskills link >/dev/null
  plist="$h/Library/LaunchAgents/com.moskills.self-update.plist"
  mkdir -p "$(dirname "$plist")"
  printf 'keep scheduler\n' > "$plist"
  for action in setup link unlink uninstall self-update schedule-update; do
    out="$TMP_ROOT/npm-$action.txt"
    HOME=$h MOSKILLS_DISTRIBUTION=npm MOSKILLS_NO_LAUNCHCTL=1 run_moskills "$action" --yes >"$out" 2>&1 && fail "npm distribution must refuse $action"
    assert_contains "$out" 'npm'
    [ "$(readlink "$h/.agents/skills/tdd")" = "$ROOT_DIR/templates/claude/skills/tdd" ] || fail "refused $action must preserve links"
    assert_contains "$plist" 'keep scheduler'
  done
  HOME=$h MOSKILLS_DISTRIBUTION=npm run_moskills version >/dev/null || fail 'npm distribution must support version'
  project=$(make_project npm-project)
  HOME=$h MOSKILLS_DISTRIBUTION=npm run_moskills init --agents --target "$project" >/dev/null || fail 'npm distribution must support project init'
  HOME=$h MOSKILLS_DISTRIBUTION=npm run_moskills doctor --target "$project" >/dev/null || fail 'npm project init must pass doctor'
  pass 'npm distribution refuses standalone lifecycle mutations'
}

# ---------- evolvebooks ----------
EB_SCRIPT="$ROOT_DIR/templates/claude/skills/evolvebook/scripts/evolvebook.sh"

eb_home() { # $1 = name -> fresh fake HOME
  h="$TMP_ROOT/ebhome-$1"
  mkdir -p "$h"
  printf '%s\n' "$h"
}

eb() { # runs the helper with HOME=$EBH from directory $EBD (default: TMP_ROOT)
  (cd "${EBD:-$TMP_ROOT}" && HOME=$EBH sh "$EB_SCRIPT" "$@")
}

eb_book() { # $1 = name; configured default home with one book
  EBH=$(eb_home "$1")
  eb setup --default >/dev/null
  eb new article --purpose 'Dev articles' --use-when 'writing a dev article' --choices 'topic, format, hook, length' >/dev/null
  BOOK="$EBH/.evolvebooks/article"
}

test_evolvebook_skill_is_registered_and_valid() {
  assert_contains "$ROOT_DIR/.claude-plugin/plugin.json" './templates/claude/skills/evolvebook'
  sk="$ROOT_DIR/templates/claude/skills/evolvebook/SKILL.md"
  [ "$(sed -n 1p "$sk")" = '---' ] || fail 'SKILL.md must start with frontmatter'
  sed -n '2,4p' "$sk" | grep -qx 'name: evolvebook' || fail 'frontmatter name must be evolvebook'
  sed -n '2,4p' "$sk" | grep -q '^description: "Keeps one guide per kind of job' || fail 'frontmatter description must lead with what the skill does'
  assert_contains "$sk" 'Primary goal: Every run of a job follows its evolvebook and adds a Done row, plus any Example, Never rule or Mistake the user approved.'
  assert_contains "$sk" '${CLAUDE_SKILL_DIR}/scripts/evolvebook.sh'
  # the skill is the slash command: a same-named command file would shadow it in Claude Code
  assert_not_exists "$ROOT_DIR/templates/claude/commands/evolvebook.md"
  assert_contains "$sk" '`/evolvebook` is this skill'
  tpl="$ROOT_DIR/templates/claude/skills/evolvebook/book/SKILL.md.tpl"
  sed -n '2,4p' "$tpl" | grep -qx 'name: {{name}}' || fail 'book template must carry a name'
  assert_not_exists "$ROOT_DIR/templates/claude/skills/evolvebook/book/SKILL.md"
  pass 'evolvebook skill is registered, valid, and is its own slash command'
}

test_evolvebook_unconfigured_asks_for_setup() {
  EBH=$(eb_home unconfigured)
  out="$TMP_ROOT/eb-unconf.txt"
  eb where >"$out"
  assert_contains "$out" 'configured=no'
  rc=0; eb new article >"$out" 2>&1 || rc=$?
  [ "$rc" -eq 3 ] || fail "new without a home must exit 3, got $rc"
  assert_contains "$out" '/evolvebook setup'
  eb list >"$out"; assert_contains "$out" 'not configured'
  eb hook >"$out"; [ ! -s "$out" ] || fail 'hook must be silent when not configured'
  assert_not_exists "$EBH/.evolvebooks"
  pass 'evolvebook without a home points to setup and writes nothing'
}

test_evolvebook_home_resolution_order() {
  EBH=$(eb_home order)
  proj="$TMP_ROOT/eb-order-proj"; mkdir -p "$proj/sub/deep"
  EBD="$proj/sub/deep"
  mkdir -p "$EBH/.evolvebooks"; : > "$EBH/.evolvebooks/EVOLVEBOOKS.md"
  eb where | grep -qx "home=$EBH/.evolvebooks" || fail 'default home must be used last'
  mkdir -p "$EBH/.config/evolvebooks"; printf '{ "home": "~/from-config" }\n' > "$EBH/.config/evolvebooks/config.json"
  eb where | grep -qx "home=$EBH/from-config" || fail 'user config must beat the default'
  printf '{ "home": "books" }\n' > "$proj/.evolvebooks.json"
  eb where | grep -qx "home=$proj/books" || fail '.evolvebooks.json (walking up) must beat the user config'
  (cd "$EBD" && HOME=$EBH EVOLVEBOOKS_HOME=/tmp/from-env sh "$EB_SCRIPT" where) | grep -qx 'home=/tmp/from-env' || fail 'EVOLVEBOOKS_HOME must win'
  EBD=''
  pass 'evolvebook home order: env > .evolvebooks.json > user config > default'
}

test_evolvebook_setup_modes() {
  EBH=$(eb_home setup)
  out="$TMP_ROOT/eb-setup.txt"
  eb setup --default >"$out"
  assert_file "$EBH/.evolvebooks/EVOLVEBOOKS.md"
  [ -d "$EBH/.evolvebooks/shared" ] || fail 'setup must create shared/'
  assert_contains "$EBH/.config/evolvebooks/config.json" "$EBH/.evolvebooks"
  assert_contains "$out" '/evolvebook new'
  vault="$TMP_ROOT/eb-vault"; mkdir -p "$vault"
  eb setup --obsidian "$vault" >"$out"
  assert_contains "$out" 'does not look like an Obsidian vault'
  assert_file "$vault/Evolvebooks/EVOLVEBOOKS.md"
  eb setup --project-only >"$out"
  eb where | grep -qx 'home=project-only' || fail 'project-only mode expected'
  printf '2\n%s\nBooks\n' "$vault" > "$TMP_ROOT/eb-answers.txt"
  (cd "$TMP_ROOT" && HOME=$EBH MOSKILLS_TTY="$TMP_ROOT/eb-answers.txt" sh "$EB_SCRIPT" setup) >"$out"
  assert_file "$vault/Books/EVOLVEBOOKS.md"
  pass 'evolvebook setup: default, Obsidian, project-only, one interactive question'
}

test_evolvebook_new_creates_a_complete_book() {
  eb_book new
  for f in SKILL.md brief.md examples.md choices.md never.md check.md done.md mistakes.md toolbox/README.md; do
    assert_file "$BOOK/$f"
  done
  assert_contains "$BOOK/SKILL.md" 'name: article'
  assert_contains "$BOOK/SKILL.md" 'description: "Runs the article evolvebook: a guide for article jobs that improves every run. Use when writing a dev article, even if the user does not say article."'
  assert_contains "$BOOK/SKILL.md" 'Primary goal: Dev articles'
  assert_contains "$BOOK/done.md" '| Date | What | topic | format | hook | length | Manual steps |'
  assert_contains "$BOOK/choices.md" '## hook'
  assert_contains "$EBH/.evolvebooks/EVOLVEBOOKS.md" '| article | Dev articles | 0 | 0 | - | home |'
  ! grep -rq '{{' "$BOOK" || fail 'no template marker may remain'
  out="$TMP_ROOT/eb-new.txt"
  eb new article >"$out" 2>&1 && fail 'duplicate book must be refused'
  eb new tdd >"$out" 2>&1 && fail 'a book must not shadow a moskills skill'
  assert_contains "$out" 'already a moskills skill'
  eb new 'Bad Name' >"$out" 2>&1 && fail 'invalid name must be refused'
  pass 'evolvebook new creates a complete book and refuses bad names'
}

test_evolvebook_repeat_check() {
  eb_book repeat
  out="$TMP_ROOT/eb-repeat.txt"
  eb repeat article topic=angular format=tutorial hook=story length=long >"$out" || fail 'first run must pass'
  assert_contains "$out" 'PASS: no earlier runs'
  eb record article 'Signals intro' topic=angular format=tutorial hook=story length=long >/dev/null
  eb repeat article topic=Angular format=tutorial hook=question length=long >"$out" && fail '1 of 4 differing must fail'
  assert_contains "$out" 'FAIL: too close'
  assert_contains "$out" 'Same: topic, format, length'
  eb repeat article topic=nestjs format=tutorial hook=question length=long >"$out" || fail '2 of 4 differing must pass'
  rc=0; eb repeat article topic=nestjs >"$out" 2>&1 || rc=$?
  [ "$rc" -eq 5 ] || fail "missing choices must exit 5, got $rc"
  assert_contains "$out" 'missing choices: format, hook, length'
  eb repeat article topic=a format=b hook=c length=d colour=e >"$out" 2>&1 && fail 'unknown choice must be refused'
  printf 'Repeat threshold: 4\n' >> "$BOOK/choices.md"
  eb repeat article topic=nestjs format=tutorial hook=question length=short >"$out" && fail 'threshold 4 must fail at 3 differing'
  pass 'evolvebook repeat check: pass, fail, missing choices, threshold'
}

test_evolvebook_record_updates_done_list_and_index() {
  eb_book record
  eb record article 'Guards | pipes' topic=nestjs format=howto hook=stat length=short --steps 'resize images; check links' >/dev/null
  assert_contains "$BOOK/done.md" "| $(date +%Y-%m-%d) | Guards / pipes | nestjs | howto | stat | short | resize images; check links |"
  printf '\n## 2026-01-01 — First\n- Verdict: good\n' >> "$BOOK/examples.md"
  out="$TMP_ROOT/eb-list.txt"; eb list >"$out"
  assert_contains "$out" "| article | Dev articles | 1 | 1 | $(date +%Y-%m-%d) | home |"
  assert_contains "$EBH/.evolvebooks/EVOLVEBOOKS.md" '| article | Dev articles | 1 | 1 |'
  # books made before the Primary goal line still list their Purpose
  sed 's/^Primary goal: /Purpose: /' "$BOOK/SKILL.md" > "$BOOK/SKILL.tmp" && mv "$BOOK/SKILL.tmp" "$BOOK/SKILL.md"
  eb list >"$out"
  assert_contains "$out" "| article | Dev articles | 1 | 1 |"
  pass 'evolvebook record appends a Done row and rebuilds the index'
}

test_evolvebook_suggest_promotions() {
  eb_book suggest
  out="$TMP_ROOT/eb-suggest.txt"
  eb suggest article >"$out"; assert_contains "$out" 'Nothing to propose.'
  printf '\n## 2026-01-01 — Heavy hero image\n- Rule: webp under 200KB\n- Seen: 2\n\n## 2026-01-02 — Old one\n- Seen: 5\n- Promoted: never.md\n' >> "$BOOK/mistakes.md"
  eb record article one topic=a format=a hook=a length=a --steps 'Resize images; write alt' >/dev/null
  eb record article two topic=b format=b hook=b length=b --steps 'resize images' >/dev/null
  eb suggest article >"$out"
  assert_not_contains "$out" 'Toolbox'
  eb record article three topic=c format=c hook=c length=c --steps 'resize  images' >/dev/null
  eb suggest article >"$out"
  assert_contains "$out" 'Never list: "Heavy hero image" was seen 2 times'
  assert_not_contains "$out" 'Old one'
  assert_contains "$out" 'Toolbox: "resize images" was done by hand in 3 runs'
  assert_not_contains "$out" 'write alt'
  printf -- '- resize images -> resize.sh\n' >> "$BOOK/toolbox/README.md"
  eb suggest article >"$out"; assert_not_contains "$out" 'Toolbox'
  pass 'evolvebook suggest: Mistake at Seen 2 -> Never list, step in 3 runs -> Toolbox'
}

test_evolvebook_scan_refuses_secrets() {
  EBH=$(eb_home scan)
  s="$TMP_ROOT/eb-secret.md"
  printf 'aws AKIAABCDEFGHIJKLMNOP\n' > "$s"; eb scan "$s" >/dev/null && fail 'AWS key must be flagged'
  printf 'iban FR76 3000 6000 0112 3456 7890 189\n' > "$s"; eb scan "$s" >/dev/null && fail 'IBAN must be flagged'
  printf 'api_key = "abcd1234efgh5678"\n' > "$s"; eb scan "$s" >/dev/null && fail 'api key assignment must be flagged'
  printf -- '-----BEGIN RSA PRIVATE KEY-----\n' > "$s"; eb scan "$s" >/dev/null && fail 'private key must be flagged'
  out="$TMP_ROOT/eb-scan.txt"
  printf 'aws AKIAABCDEFGHIJKLMNOP\n' > "$s"; eb scan "$s" >"$out" || true
  assert_not_contains "$out" 'AKIA'
  eb scan "$ROOT_DIR"/templates/claude/skills/evolvebook/book/* >/dev/null || fail 'book templates must scan clean'
  pass 'evolvebook scan flags secrets without printing them'
}

test_evolvebook_export_is_one_self_contained_file() {
  eb_book export
  printf 'voice: [direct]\n' > "$EBH/.evolvebooks/shared/brand.md"
  printf 'resize\n' > "$BOOK/toolbox/resize.sh"
  out="$TMP_ROOT/eb-export.md"
  eb export article --out "$out" >/dev/null
  for f in SKILL.md brief.md examples.md choices.md never.md check.md done.md mistakes.md toolbox/resize.sh shared/brand.md; do
    assert_contains "$out" "<!-- file: $f -->"
  done
  assert_contains "$out" 'paste them back'
  printf '\nkey AKIAABCDEFGHIJKLMNOP\n' >> "$BOOK/examples.md"
  eb export article --out "$TMP_ROOT/eb-export2.md" >/dev/null 2>&1 && fail 'export with a secret must be refused'
  assert_not_exists "$TMP_ROOT/eb-export2.md"
  pass 'evolvebook export bundles one file and refuses secrets'
}

test_evolvebook_link_and_unlink() {
  eb_book link
  mkdir -p "$EBH/.claude" "$EBH/.agents/skills" "$EBH/.gemini"
  mkdir -p "$EBH/.agents/skills/mine"
  eb new mine --choices a >/dev/null
  out="$TMP_ROOT/eb-link.txt"
  eb link >"$out"
  for d in .claude/skills .agents/skills .gemini/config/skills; do
    [ "$(readlink "$EBH/$d/article")" = "$BOOK" ] || fail "expected article link in $d"
  done
  [ ! -L "$EBH/.agents/skills/mine" ] || fail 'a real folder must never be replaced'
  assert_contains "$out" 'skipped mine'
  eb link >"$out"; assert_contains "$out" 'ok      article'
  rm -rf "$BOOK"
  eb status >"$out"; assert_contains "$out" 'broken link'
  eb unlink >/dev/null
  assert_not_exists "$EBH/.claude/skills/article"
  [ -d "$EBH/.agents/skills/mine" ] || fail 'unlink must keep real folders'
  pass 'evolvebook link symlinks books into agents, never replaces, unlink cleans up'
}

test_evolvebook_project_books_win_and_link_relative() {
  eb_book project
  proj="$TMP_ROOT/eb-proj"; mkdir -p "$proj/src"
  git -C "$proj" init >/dev/null 2>&1
  EBD="$proj/src"
  eb new article --project --purpose 'Team articles' --choices 'topic' >/dev/null
  assert_file "$proj/.evolvebooks/article/SKILL.md"
  eb path article | grep -qx "$proj/.evolvebooks/article" || fail 'project book must win'
  out="$TMP_ROOT/eb-proj-list.txt"; eb list >"$out"
  assert_contains "$out" '| article | Team articles | 0 | 0 | - | project |'
  eb link >/dev/null
  [ "$(readlink "$proj/.claude/skills/article")" = '../../.evolvebooks/article' ] || fail 'project book must link relatively'
  assert_file "$proj/.claude/skills/article/SKILL.md"
  EBD=''
  pass 'evolvebook project books override personal ones and link relatively'
}

test_evolvebook_obsidian_home_stays_inside_its_folder() {
  EBH=$(eb_home vault)
  vault="$TMP_ROOT/eb-vault-scope"; mkdir -p "$vault/.obsidian" "$vault/Daily"
  printf 'private\n' > "$vault/Daily/note.md"
  before=$(cd "$vault" && find . -path ./Evolvebooks -prune -o -type f -print | sort | xargs cksum)
  eb setup --obsidian "$vault" >/dev/null
  eb new article --choices 'topic,format' >/dev/null
  eb record article one topic=a format=b >/dev/null
  eb export article --out "$vault/Evolvebooks/article-export.md" >/dev/null
  after=$(cd "$vault" && find . -path ./Evolvebooks -prune -o -type f -print | sort | xargs cksum)
  [ "$before" = "$after" ] || fail 'nothing outside the vault subfolder may change'
  assert_file "$vault/Evolvebooks/article/SKILL.md"
  pass 'evolvebook home inside a vault writes only inside its folder'
}

test_evolvebook_hook_lists_books() {
  eb_book hook
  out="$TMP_ROOT/eb-hook.json"
  eb hook >"$out"
  assert_contains "$out" '"systemMessage": "Evolvebooks: article"'
  assert_contains "$out" '"hookEventName": "SessionStart"'
  assert_contains "$ROOT_DIR/hooks/hooks.json" 'evolvebook.sh\" hook'
  pass 'evolvebook hook lists books at session start'
}

test_moskills_cli_reports_evolvebooks() {
  h=$(eb_home cli)
  project=$(make_project eb-cli)
  out="$TMP_ROOT/eb-cli.txt"
  HOME=$h run_moskills init --target "$project" >"$out"
  assert_contains "$out" 'Evolvebooks: not configured. Run /evolvebook setup'
  HOME=$h run_moskills doctor --target "$project" >"$out" || fail 'evolvebooks must not fail doctor'
  assert_contains "$out" 'evolvebooks home: not configured'
  HOME=$h run_moskills evolvebook setup --default >/dev/null
  HOME=$h run_moskills doctor --target "$project" >"$out" || fail 'doctor must still pass'
  assert_contains "$out" "evolvebooks home: $h/.evolvebooks (0 books)"
  HOME=$h run_moskills evolvebook where >"$out"
  assert_contains "$out" 'configured=yes'
  HOME=$h run_moskills status --target "$h" >"$out"
  assert_contains "$out" "Evolvebooks: $h/.evolvebooks"
  pass 'moskills init, doctor, status and evolvebook passthrough report evolvebooks'
}

test_project_book_passes_commit_guard() {
  h=$(eb_home guard)
  project=$(make_project eb-guard)
  git -C "$project" init >/dev/null 2>&1
  git -C "$project" config user.email tests@example.invalid
  git -C "$project" config user.name Tests
  run_moskills init --target "$project" --with-hooks >/dev/null
  (cd "$project" && HOME=$h sh "$EB_SCRIPT" setup --project-only >/dev/null && HOME=$h sh "$EB_SCRIPT" new article --choices 'topic' >/dev/null)
  git -C "$project" add -A
  git -C "$project" commit -qm init >"$TMP_ROOT/eb-guard.txt" 2>&1 || fail 'a new project book must pass the commit guard'
  pass 'a new project evolvebook passes the pre-commit guard'
}

test_one_line_install_sets_up_evolvebooks() {
  h=$(make_home eb-install)
  dest="$h/.moskills"
  out="$TMP_ROOT/eb-install.txt"
  run_install "$h" "$dest" >"$out" 2>&1 || fail 'install.sh must succeed'
  assert_file "$h/.evolvebooks/EVOLVEBOOKS.md"
  [ -L "$h/.agents/skills/evolvebook" ] || fail 'evolvebook skill must be linked into agents'
  (cd "$TMP_ROOT" && HOME=$h sh "$h/.local/bin/moskills" evolvebook new article --choices topic) >/dev/null || fail 'moskills evolvebook must work from the launcher'
  assert_file "$h/.evolvebooks/article/SKILL.md"
  pass 'one-line install gives moskills and a ready evolvebooks home'
}

test_setup_installs_claude_code_plugin() {
  h=$(make_home eb-claude)
  stub="$TMP_ROOT/claude-stub"; log="$TMP_ROOT/claude-calls.txt"
  printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$log" > "$stub"; chmod +x "$stub"
  : > "$log"
  HOME=$h MOSKILLS_CLAUDE=$stub MOSKILLS_NO_LAUNCHCTL=1 run_moskills setup --yes >"$TMP_ROOT/eb-claude.txt"
  assert_contains "$log" 'plugin marketplace add Mouad1/moskills'
  assert_contains "$log" 'plugin install moskills@moskills'
  assert_contains "$TMP_ROOT/eb-claude.txt" 'moskills plugin installed'
  printf '#!/bin/sh\necho "moskills@moskills"\n' > "$stub"
  HOME=$h MOSKILLS_CLAUDE=$stub MOSKILLS_NO_LAUNCHCTL=1 run_moskills setup --yes >"$TMP_ROOT/eb-claude2.txt"
  assert_contains "$TMP_ROOT/eb-claude2.txt" 'already installed'
  pass 'setup installs the Claude Code plugin when Claude Code is found'
}

test_related_skills_know_evolvebooks() {
  sk="$ROOT_DIR/templates/claude/skills"
  assert_contains "$sk/gatekeeper/SKILL.md" 'Human Check:'
  assert_contains "$sk/gatekeeper/SKILL.md" 'check.md'
  assert_contains "$sk/learn/SKILL.md" 'mistakes.md'
  assert_contains "$sk/learn/SKILL.md" 'Seen: 2'
  assert_contains "$sk/align-intent/SKILL.md" 'Self-authored under delegation'
  assert_contains "$sk/preview/SKILL.md" 'Self-authored under delegation'
  assert_contains "$ROOT_DIR/templates/managed/base.md" '/evolvebook'
  assert_contains "$ROOT_DIR/templates/managed/base.md" 'EVOLVEBOOKS.md'
  assert_contains "$ROOT_DIR/templates/managed/base.md" '/align-intent -> /evolvebook use (if a book matches)'
  pass 'gatekeeper, learn, align-intent, preview and base.md know evolvebooks'
}

test_evolvebook_documentation() {
  doc="$ROOT_DIR/docs/evolvebook.md"
  assert_file "$doc"
  [ "$(grep -c '^```mermaid' "$doc")" -ge 2 ] || fail 'docs/evolvebook.md needs the anatomy and lifecycle diagrams'
  assert_contains "$doc" '## Anatomy'
  assert_contains "$doc" '## Lifecycle'
  assert_contains "$ROOT_DIR/docs/install.md" '## Configure evolvebooks'
  assert_contains "$ROOT_DIR/docs/install.md" 'EVOLVEBOOKS_HOME'
  assert_contains "$ROOT_DIR/docs/command-reference.md" '## /evolvebook'
  assert_contains "$ROOT_DIR/docs/lifecycle.md" '/evolvebook use'
  pass 'evolvebook documentation and diagrams exist'
}

test_evolvebook_grow_commands_write_exact_formats() {
  eb_book grow
  out="$TMP_ROOT/eb-grow.txt"
  eb example article --verdict good --title 'Signals intro' --why 'bug story opener' --where posts/a.md >/dev/null
  assert_contains "$BOOK/examples.md" "## $(date +%Y-%m-%d) — Signals intro"
  assert_contains "$BOOK/examples.md" '- Verdict: good'
  eb example article --verdict maybe --title x --why y >"$out" 2>&1 && fail 'verdict must be good or bad'
  eb example article --verdict bad --title leak --why 'key AKIAABCDEFGHIJKLMNOP' >"$out" 2>&1 && fail 'an example with a secret must be refused'
  assert_not_contains "$BOOK/examples.md" 'AKIA'
  eb never article --never 'emojis in headings' --instead 'plain headings' >/dev/null
  assert_contains "$BOOK/never.md" '- Never: emojis in headings'
  assert_contains "$BOOK/never.md" '  Instead: plain headings'
  eb never article --never 'no instead' >"$out" 2>&1 && fail 'a Never rule without Instead must be refused'
  eb mistake article --title 'Heavy hero image' --context publish --mistake '3MB png' --rule 'webp under 200KB' >/dev/null
  eb mistake article --title 'heavy hero image' >"$out"
  assert_contains "$out" 'Seen: 2'
  [ "$(grep -c 'Heavy hero image' "$BOOK/mistakes.md")" = 1 ] || fail 'same title must raise Seen, not add an entry'
  eb suggest article >"$out"; assert_contains "$out" 'Never list: "Heavy hero image"'
  eb never article --never 'png heroes' --instead 'webp under 200KB' --from-mistake 'Heavy hero image' >/dev/null
  assert_contains "$BOOK/mistakes.md" '- Promoted: never.md'
  eb suggest article >"$out"; assert_contains "$out" 'Nothing to propose.'
  pass 'evolvebook example, never and mistake write exact formats and refuse secrets'
}

test_diagrams_folder_is_complete_and_in_sync() {
  dir="$ROOT_DIR/docs/diagrams"
  assert_file "$dir/README.md"
  assert_file "$dir/render.sh"
  for d in moskills-workflow evolvebook-anatomy evolvebook-lifecycle; do
    assert_file "$dir/$d.mmd"; assert_file "$dir/$d.svg"; assert_file "$dir/$d.png"
    assert_contains "$dir/README.md" "$d.svg"
  done
  n=0
  for d in evolvebook-anatomy evolvebook-lifecycle; do
    n=$((n + 1))
    awk -v want="$n" '/^```mermaid/ { k++; on=(k==want); next } /^```/ { on=0 } on' "$ROOT_DIR/docs/evolvebook.md" > "$TMP_ROOT/inline-$d.mmd"
    cmp -s "$TMP_ROOT/inline-$d.mmd" "$dir/$d.mmd" || fail "$d.mmd differs from the diagram inlined in docs/evolvebook.md"
  done
  assert_contains "$ROOT_DIR/README.md" 'docs/diagrams/moskills-flow.png'
  for f in moskills-flow.excalidraw moskills-flow.png moskills-flow.md 00-inventory.md scenes/moskills-flow.mjs; do assert_file "$dir/$f"; done
  pass 'docs/diagrams holds every diagram as source, SVG and PNG, in sync with the docs'
}

# ---------- plugin updates ----------
notice_latest() { # $1 = name, $2 = latest version on "GitHub"; rest = notice args
  n=$1; lv=$2; shift 2
  printf '%s\n' "$lv" > "$TMP_ROOT/latest-$n"
  MOSKILLS_NO_UPDATE_CHECK=0 MOSKILLS_LATEST_URL="file://$TMP_ROOT/latest-$n" \
    MOSKILLS_CACHE_DIR="$TMP_ROOT/cache-$n" run_moskills notice "$@"
}

test_npm_notice_uses_available_update_commands() {
  project=$(make_project npm-notice)
  run_moskills init --target "$project" >/dev/null
  sed 's/"version": "[^"]*"/"version": "0.0.1"/' "$project/.moskills.json" > "$project/.moskills.json.tmp"
  mv "$project/.moskills.json.tmp" "$project/.moskills.json"
  for mode in plain hook; do
    out="$TMP_ROOT/npm-notice-$mode.txt"
    if [ "$mode" = hook ]; then
      MOSKILLS_DISTRIBUTION=npm run_moskills notice --target "$project" --hook > "$out"
    else MOSKILLS_DISTRIBUTION=npm run_moskills notice --target "$project" > "$out"; fi
    assert_contains "$out" 'moskills sync'
    assert_not_contains "$out" '/moskills-sync'
    if [ "$mode" = hook ]; then
      MOSKILLS_DISTRIBUTION=npm notice_latest "npm-$mode" 99.0.0 --target "$project" --hook > "$out"
    else MOSKILLS_DISTRIBUTION=npm notice_latest "npm-$mode" 99.0.0 --target "$project" > "$out"; fi
    assert_contains "$out" 'npm update -g moskills'
    assert_not_contains "$out" 'self-update'
    assert_not_contains "$out" '/plugin'
  done
  printf '{ "version": "99.0.0" }\n' > "$project/.moskills.json"
  MOSKILLS_DISTRIBUTION=npm run_moskills notice --target "$project" > "$out"
  assert_contains "$out" 'npm update -g moskills'
  assert_not_contains "$out" 'update the moskills plugin'
  pass 'npm notice recommends npm update and project sync'
}

test_notice_reports_newer_release() {
  project=$(make_project notice-latest)
  out="$TMP_ROOT/notice-latest.txt"
  notice_latest newer 99.0.0 --target "$project" --hook >"$out"
  assert_contains "$out" 'moskills v99.0.0 is available'
  assert_contains "$out" '/plugin update moskills@moskills'
  assert_contains "$out" '"hookEventName": "SessionStart"'
  notice_latest plain 99.0.0 --target "$project" >"$out"
  assert_contains "$out" 'run moskills self-update'
  notice_latest same "$(cat "$ROOT_DIR/VERSION")" --target "$project" >"$out"
  [ ! -s "$out" ] || fail 'notice must be silent when the plugin is the latest release'
  notice_latest older 0.0.1 --target "$project" >"$out"
  [ ! -s "$out" ] || fail 'notice must be silent when GitHub is behind the plugin'
  pass 'notice reports a newer moskills release, in and outside a project'
}

test_notice_caches_latest_and_survives_offline() {
  project=$(make_project notice-cache)
  out="$TMP_ROOT/notice-cache.txt"
  notice_latest cache 99.0.0 --target "$project" >/dev/null
  rm -f "$TMP_ROOT/latest-cache"
  MOSKILLS_NO_UPDATE_CHECK=0 MOSKILLS_LATEST_URL="file://$TMP_ROOT/latest-cache" \
    MOSKILLS_CACHE_DIR="$TMP_ROOT/cache-cache" run_moskills notice --target "$project" >"$out"
  assert_contains "$out" 'v99.0.0 is available'
  MOSKILLS_NO_UPDATE_CHECK=0 MOSKILLS_LATEST_URL="file://$TMP_ROOT/missing" \
    MOSKILLS_CACHE_DIR="$TMP_ROOT/cache-offline" run_moskills notice --target "$project" >"$out" || fail 'notice must never fail'
  [ ! -s "$out" ] || fail 'notice must be silent when the release check fails'
  assert_file "$TMP_ROOT/cache-offline/latest-version"
  printf '99.0.0\n' > "$TMP_ROOT/latest-off"
  MOSKILLS_LATEST_URL="file://$TMP_ROOT/latest-off" MOSKILLS_CACHE_DIR="$TMP_ROOT/cache-off" \
    run_moskills notice --target "$project" >"$out"
  [ ! -s "$out" ] || fail 'MOSKILLS_NO_UPDATE_CHECK=1 must skip the release check'
  pass 'notice caches the latest release daily, stays silent offline, can be turned off'
}

test_plugin_autoupdate_edits_claude_settings_safely() {
  h="$TMP_ROOT/home-autoupdate"; mkdir -p "$h/.claude"
  printf '{\n  "model": "opus",\n  "extraKnownMarketplaces": { "moskills": { "source": { "source": "directory", "path": "/dev/moskills" } } }\n}\n' > "$h/.claude/settings.json"
  out="$TMP_ROOT/autoupdate.txt"
  HOME=$h run_moskills plugin-autoupdate --check >"$out"; assert_contains "$out" ': off'
  HOME=$h run_moskills plugin-autoupdate >"$out" || fail 'plugin-autoupdate must succeed'
  python3 - "$h/.claude/settings.json" <<'PY' || fail 'settings must keep other keys and the existing source, with autoUpdate true'
import json, sys
d = json.load(open(sys.argv[1]))
m = d["extraKnownMarketplaces"]["moskills"]
assert d["model"] == "opus" and m["autoUpdate"] is True and m["source"]["source"] == "directory"
PY
  HOME=$h run_moskills plugin-autoupdate --check >"$out"; assert_contains "$out" ': on'
  h2="$TMP_ROOT/home-autoupdate-new"; mkdir -p "$h2"
  HOME=$h2 run_moskills plugin-autoupdate >/dev/null
  assert_contains "$h2/.claude/settings.json" '"repo": "Mouad1/moskills"'
  h3="$TMP_ROOT/home-autoupdate-bad"; mkdir -p "$h3/.claude"; printf '{ broken' > "$h3/.claude/settings.json"
  HOME=$h3 run_moskills plugin-autoupdate >"$out" 2>&1 && fail 'invalid settings must not be rewritten'
  [ "$(cat "$h3/.claude/settings.json")" = '{ broken' ] || fail 'invalid settings file was modified'
  assert_contains "$out" '/plugin -> Marketplaces'
  h4="$TMP_ROOT/home-autoupdate-ui"; mkdir -p "$h4/.claude/plugins"
  printf '{ "moskills": { "autoUpdate": true } }\n' > "$h4/.claude/plugins/known_marketplaces.json"
  HOME=$h4 run_moskills plugin-autoupdate --check >"$out"; assert_contains "$out" ': on'
  pass 'plugin-autoupdate turns on Claude Code auto-update without breaking settings'
}

test_plugin_source_warns_when_not_github() {
  h="$TMP_ROOT/home-source"; mkdir -p "$h/.claude/plugins"
  project=$(make_project plugin-source)
  out="$TMP_ROOT/plugin-source.txt"
  printf '{ "moskills": { "source": { "source": "directory", "path": "/old/moskills/.worktrees/pr39" }, "autoUpdate": true } }\n' > "$h/.claude/plugins/known_marketplaces.json"
  HOME=$h MOSKILLS_LOCAL_PLUGIN=0 run_moskills plugin-autoupdate --check >"$out"
  assert_contains "$out" '/old/moskills/.worktrees/pr39'
  assert_contains "$out" 'not GitHub'
  assert_contains "$out" '/plugin marketplace remove moskills'
  assert_contains "$out" '/plugin marketplace add Mouad1/moskills'
  HOME=$h MOSKILLS_LOCAL_PLUGIN=0 run_moskills notice --target "$project" --hook >"$out"
  assert_contains "$out" '.worktrees/pr39'
  python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$out" || fail 'notice --hook must stay valid JSON'
  HOME=$h MOSKILLS_LOCAL_PLUGIN=1 run_moskills notice --target "$project" >"$out"
  [ ! -s "$out" ] || fail 'MOSKILLS_LOCAL_PLUGIN=1 must silence the source warning'
  printf '{ "moskills": { "source": { "source": "github", "repo": "Mouad1/moskills" }, "autoUpdate": true } }\n' > "$h/.claude/plugins/known_marketplaces.json"
  HOME=$h MOSKILLS_LOCAL_PLUGIN=0 run_moskills notice --target "$project" >"$out"
  [ ! -s "$out" ] || fail 'a GitHub source needs no warning'
  printf '{ "moskills": { "source": { "source": "git", "url": "https://github.com/Mouad1/moskills.git" } } }\n' > "$h/.claude/plugins/known_marketplaces.json"
  HOME=$h MOSKILLS_LOCAL_PLUGIN=0 run_moskills notice --target "$project" >"$out"
  [ ! -s "$out" ] || fail 'a git URL to Mouad1/moskills needs no warning'
  if command -v node >/dev/null 2>&1; then
    printf '{ "moskills": { "source": { "source": "directory", "path": "/x" } } }\n' > "$h/k.json"
    rc=0; node "$ROOT_DIR/lib/claude-settings.js" source "$h/none.json" "$h/k.json" >"$out" || rc=$?
    [ "$rc" -eq 4 ] || fail "node source must exit 4 for a local folder, got $rc"
    assert_contains "$out" 'directory /x'
  fi
  pass 'plugin source check names a stale local marketplace and the fix'
}

test_claude_settings_node_fallback_matches() {
  command -v node >/dev/null 2>&1 || { pass 'claude-settings node fallback (skipped: no node)'; return 0; }
  d="$TMP_ROOT/node-settings"; mkdir -p "$d"
  printf '{ "theme": "dark" }\n' > "$d/settings.json"
  node "$ROOT_DIR/lib/claude-settings.js" check "$d/settings.json" "$d/none.json" && fail 'node check must report off'
  node "$ROOT_DIR/lib/claude-settings.js" enable "$d/settings.json" "$d/none.json" || fail 'node enable must succeed'
  node "$ROOT_DIR/lib/claude-settings.js" check "$d/settings.json" "$d/none.json" || fail 'node check must report on'
  assert_contains "$d/settings.json" '"theme": "dark"'
  printf 'nope' > "$d/bad.json"
  rc=0; node "$ROOT_DIR/lib/claude-settings.js" enable "$d/bad.json" "$d/none.json" || rc=$?
  [ "$rc" -eq 3 ] || fail "node must exit 3 on invalid JSON, got $rc"
  pass 'claude-settings node fallback behaves like the python one'
}

test_setup_turns_on_plugin_autoupdate() {
  h=$(make_home setup-autoupdate)
  stub="$TMP_ROOT/claude-installed"
  printf '#!/bin/sh\necho "moskills@moskills"\n' > "$stub"; chmod +x "$stub"
  out="$TMP_ROOT/setup-autoupdate.txt"
  HOME=$h MOSKILLS_CLAUDE=$stub MOSKILLS_NO_LAUNCHCTL=1 run_moskills setup --yes >"$out"
  assert_contains "$h/.claude/settings.json" '"autoUpdate": true'
  HOME=$h MOSKILLS_CLAUDE=$stub MOSKILLS_NO_LAUNCHCTL=1 run_moskills setup --yes >"$out"
  assert_contains "$out" 'automatic moskills updates are on'
  pass 'setup turns on Claude Code auto-update for moskills'
}

test_plugin_commands_offer_autoupdate() {
  assert_contains "$ROOT_DIR/commands/moskills-doctor.md" 'plugin-autoupdate --check'
  assert_contains "$ROOT_DIR/commands/moskills-sync.md" 'plugin-autoupdate --check'
  pass '/moskills-doctor and /moskills-sync offer automatic updates'
}

test_init_antigravity_installs_native_assets() {
  d=$(make_project init-antigravity)
  run_moskills init --antigravity --target "$d" >/dev/null
  [ -f "$d/.agents/skills/tdd/SKILL.md" ] || fail 'expected .agents/skills/tdd/SKILL.md'
  [ -f "$d/.agents/rules/moskills-base.md" ] || fail 'expected .agents/rules/moskills-base.md'
  [ -f "$d/.agents/hooks/moskills-hook.cjs" ] || fail 'expected .agents/hooks/moskills-hook.cjs'
  [ -f "$d/.agents/hooks.json" ] || fail 'expected .agents/hooks.json'
  assert_contains "$d/.moskills.json" '"antigravity": true'
  assert_contains "$d/.moskills.json" '"agents": true'
  assert_contains "$d/AGENTS.md" 'Antigravity rules live in .agents/rules/'
  pass 'init --antigravity installs rules, skills, hooks.json, and AGENTS.md block'
}

test_init_antigravity_can_skip_hooks() {
  d=$(make_project init-antigravity-nohooks)
  run_moskills init --antigravity --no-antigravity-hooks --target "$d" >/dev/null
  [ -f "$d/.agents/rules/moskills-base.md" ] || fail 'expected rules'
  [ ! -e "$d/.agents/hooks.json" ] || fail 'expected hooks.json skipped'
  [ ! -e "$d/.agents/hooks/moskills-hook.cjs" ] || fail 'expected hook adapter skipped'
  pass 'init --antigravity --no-antigravity-hooks skips hooks.json'
}

test_sync_maintains_antigravity_assets() {
  d=$(make_project sync-antigravity)
  run_moskills init --target "$d" >/dev/null
  [ ! -e "$d/.agents/hooks.json" ] || fail 'should not install antigravity before opt-in'
  run_moskills sync --antigravity --target "$d" >/dev/null
  [ -f "$d/.agents/rules/moskills-base.md" ] || fail 'sync --antigravity installs rules'
  [ -f "$d/.agents/hooks.json" ] || fail 'sync --antigravity installs hooks.json'
  rm "$d/.agents/hooks.json" "$d/.agents/rules/moskills-base.md"
  run_moskills sync --target "$d" >/dev/null
  [ -f "$d/.agents/hooks.json" ] || fail 'subsequent sync restores hooks.json without flag'
  [ -f "$d/.agents/rules/moskills-base.md" ] || fail 'subsequent sync restores rules without flag'
  pass 'sync --antigravity persists opt-in and restores missing assets'
}

test_doctor_reports_antigravity_soft_lock() {
  d=$(make_project doctor-antigravity)
  run_moskills init --antigravity --no-hooks --target "$d" >/dev/null
  out="$TMP_ROOT/doctor-antigravity.txt"
  MOSKILLS_DISTRIBUTION=npm run_moskills doctor --target "$d" >"$out" || true
  assert_contains "$out" 'Antigravity'
  assert_contains "$out" 'lock visual-flag: soft (Antigravity edit hook'
  pass 'doctor reports Antigravity soft locks'
}

test_link_detects_antigravity_t3_userdata() {
  h="$TMP_ROOT/home-t3-agy"
  mkdir -p "$h/.t3/userdata/providers/antigravity/abc123/config"
  HOME=$h run_moskills link >/dev/null
  [ -L "$h/.t3/userdata/providers/antigravity/abc123/config/skills/tdd" ] || fail 'expected t3 antigravity tdd symlink'
  out="$TMP_ROOT/status-t3-agy.txt"
  HOME=$h run_moskills status --target "$h" >"$out"
  assert_contains "$out" 'antigravity-t3:'
  HOME=$h run_moskills unlink >/dev/null
  [ ! -L "$h/.t3/userdata/providers/antigravity/abc123/config/skills/tdd" ] || fail 'expected unlink to remove t3 antigravity symlink'
  pass 'link/status/unlink supports standalone T3 Code Antigravity userdata dir'
}

mkdir -p "$TMP_ROOT"
test_generic_install_creates_claude_files
test_commands_point_to_matching_skills
test_skills_have_single_primary_goal
test_hooks_are_installed_by_default
test_hooks_install_with_flag
test_agent_guard_checks_staged_content_not_worktree
test_agent_guard_allows_markdown_setext_heading
test_agent_guard_allows_blocked_word_inside_longer_string
test_agent_guard_blocks_blocked_word_as_whole_word
test_agent_guard_skips_phrase_check_in_lockfiles
test_hook_install_supports_gitdir_file
test_init_installs_delegation_standard
test_sync_rewrites_marker_block_with_new_imports
test_init_adds_settings_local_to_gitignore
test_init_preserves_existing_gitignore_content
test_init_without_git_repo_skips_gitignore
test_sync_adds_missing_gitignore_entry
test_moskills_init_with_hooks_installs_git_hook
test_moskills_init_no_hooks_skips_git_hook
test_moskills_init_with_hooks_preserves_existing_hook
test_sync_restores_deleted_managed_file
test_sync_removes_retired_managed_files
test_sync_retire_skips_paths_outside_the_project
test_notice_reports_outdated_project
test_notice_reports_plugin_older_than_project
test_notice_is_silent_when_current
test_notice_is_silent_without_moskills
test_notice_hook_format_is_json
test_plugin_registers_session_start_notice
test_npm_notice_uses_available_update_commands
test_notice_reports_newer_release
test_notice_caches_latest_and_survives_offline
test_plugin_autoupdate_edits_claude_settings_safely
test_plugin_source_warns_when_not_github
test_claude_settings_node_fallback_matches
test_setup_turns_on_plugin_autoupdate
test_plugin_commands_offer_autoupdate
test_link_symlinks_skills_into_detected_agents
test_link_removes_links_to_retired_skills
test_link_skips_agents_that_are_not_installed
test_link_is_idempotent_and_retargets_stale_links
test_link_keeps_real_folders_without_replace
test_link_replace_backs_up_real_folders
test_link_installs_working_launcher
test_unlink_removes_only_moskills_links
test_init_agents_installs_project_skills_and_agents_md
test_init_without_agents_skips_agent_files
test_sync_maintains_agent_files
test_doctor_flags_missing_agents_block
test_opencode_commands_match_skills
test_init_opencode_installs_native_assets
test_init_opencode_can_skip_plugin
test_sync_maintains_opencode_assets
test_repeat_init_preserves_opencode_opt_in
test_doctor_detects_opencode_drift
test_doctor_reports_opencode_soft_lock
test_link_detects_opencode_config
test_init_antigravity_installs_native_assets
test_init_antigravity_can_skip_hooks
test_sync_maintains_antigravity_assets
test_doctor_reports_antigravity_soft_lock
test_link_detects_antigravity_t3_userdata
test_self_update_refuses_outside_git_checkout
test_schedule_update_writes_launch_agent
test_install_script_installs_standalone_copy
test_install_script_is_rerunnable
test_setup_yes_links_backs_up_and_schedules
test_setup_answers_no_changes_nothing
test_status_reports_links_and_updates
test_uninstall_removes_standalone_install
test_uninstall_keeps_development_clone
test_init_suggests_agents_when_agents_md_exists
test_first_commit_after_init_with_hooks_passes
test_guard_still_blocks_placeholders_in_project_files
test_version_files_are_consistent
test_documentation_exists

test_repeat_init_preserves_managed_edits
test_repeat_init_without_inventory_preserves_unknown_edits
test_repeat_init_restores_seeded_imports
test_repeat_init_force_overwrites_managed_edits
test_repeat_init_preserves_agents_opt_in
test_doctor_refuses_missing_checksum_inventory
test_doctor_detects_assets_missing_from_inventory
test_init_refuses_malformed_markers_without_writes
test_sync_refuses_malformed_markers_without_writes
test_link_preserves_foreign_skill_and_launcher_symlinks
test_npm_distribution_refuses_standalone_lifecycle_commands


test_evolvebook_skill_is_registered_and_valid
test_evolvebook_unconfigured_asks_for_setup
test_evolvebook_home_resolution_order
test_evolvebook_setup_modes
test_evolvebook_new_creates_a_complete_book
test_evolvebook_repeat_check
test_evolvebook_record_updates_done_list_and_index
test_evolvebook_suggest_promotions
test_evolvebook_grow_commands_write_exact_formats
test_evolvebook_scan_refuses_secrets
test_evolvebook_export_is_one_self_contained_file
test_evolvebook_link_and_unlink
test_evolvebook_project_books_win_and_link_relative
test_evolvebook_obsidian_home_stays_inside_its_folder
test_evolvebook_hook_lists_books
test_moskills_cli_reports_evolvebooks
test_project_book_passes_commit_guard
test_one_line_install_sets_up_evolvebooks
test_setup_installs_claude_code_plugin
test_related_skills_know_evolvebooks
test_evolvebook_documentation
test_diagrams_folder_is_complete_and_in_sync

printf 'All tests passed: %s\n' "$pass_count"
