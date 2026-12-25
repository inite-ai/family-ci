#!/bin/sh
# The family gate: one list of checks, run by the pre-commit hook
# (GATE_SCOPE=commit) and on a PR's head before main takes it (full), so the
# two cannot drift apart. Modelled on initeai's scripts/gate-checks.sh.
#
#   sh scripts/family.sh gate [ref]     this checkout, against ref (the hook passes HEAD)
#   sh scripts/family.sh gate <PR>      the PR's exact head in a clean worktree, then the
#   sh scripts/family.sh gate pr          `gate` status on GitHub (family/pr-gate.sh);
#                                         `pr` is the PR of the current branch
#
# The gate runs on the developer's machine, not on GitHub Actions (owner,
# 30.09.2026 and 17.11.2026: what can run locally lives in hooks and scripts;
# Actions keeps the deploys). The shared ci.yml still runs the same list on a
# dispatch.
#
# ref: the record (debt, file sizes, lint) may not rise against it.
#
# Steps, in order, each a command from .inite/standards.json "commands" or
# the profile's default:
#   node/next: <pm> run lint, <pm> run typecheck, <pm> run test, [<pm> run build]
#   python:    ruff check ., mypy, python -m pytest -q
# then `inite-standards check`.
#
# On a commit (GATE_SCOPE=commit) it stays fast: lint reads only the staged
# files, the typecheck runs whole (it is incremental), and the tests are the
# ones the staged files reach (`test-related`: vitest related, jest
# --findRelatedTests, or the repo's own command). The build, the whole suite,
# e2e, the secret scan and the dependency audit run in the PR gate.
# GATE_BUILD=1 adds the build anywhere.
#
# Each step runs in a lane of the machine (family/lock.sh): the build, the
# layout probe and the full test suite in the heavy lane, two at a time on the
# machine; lint, typecheck, the commit's related tests and standards in the
# light lane, beside it. A repo moves a step with .inite/standards.json
# "gate": {"lanes": {"test": "light"}} (lib/repo.mjs gateLanes). The heavy
# lock is held for the heavy steps only, not for the whole gate.
# INITE_GATE_HOTFIX=1 puts this run's heavy steps ahead of the normal runs
# waiting; every check runs the same.
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
std="node $here/bin/inite-standards.mjs"

# The PR gate is started from a checkout someone commits in. If git runs no
# pre-commit hook there, its commits ran no gate: 25.11.2026 a clone that was
# never installed (husky sets core.hooksPath on install) committed twice with
# nothing checked, and only the PR gate found the lint error. It stops here,
# before the PR is fetched, and says how to install the hook. Not in CI.
pr_gate() {
  top=$(git rev-parse --show-toplevel 2>/dev/null || true)
  if [ -n "$top" ]; then (cd "$top" && $std ready --hook) || exit 1; fi
  exec bash "$here/family/pr-gate.sh" "$@"
}

case "${1:-}" in
  pr) shift; pr_gate "$@" ;;
  # A flag is the PR gate's (--no-status, --repo), never a ref: `gate --no-status`
  # once ran the whole list on the working copy as if --no-status were a ref.
  --*) pr_gate "$@" ;;
  '' | *[!0-9]*) ;;
  *) pr_gate "$@" ;;
esac

ref="${1:-HEAD}"
scope="${GATE_SCOPE:-full}"

group() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::group::$1"; else echo "── $1"; fi; }
endgroup() { if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::endgroup::"; fi; }
# The lane of a step: heavy when the repo's gate config lists it (lib/repo.mjs).
lane() { case " $heavy " in *" $1 "*) echo heavy ;; *) echo light ;; esac; }
# run_cmd <name> <command> [lane key]: the step in its lane.
run_cmd() {
  name="$1"
  cmd="$2"
  [ -n "$cmd" ] || return 0
  group "$name: $cmd"
  family_lane "$(lane "${3:-$1}")" "$name of gate ($scope)"
  sh -c "$cmd" || { endgroup; echo "✗ gate: $name failed ($cmd)" >&2; exit 1; }
  endgroup
}
run_step() { run_cmd "$1" "$($std command "$1")"; }

# Two heavy runs at most on the machine (family/lock.sh), the hook included:
# each step takes its lane, and what it holds is given back on exit.
. "$here/family/lock.sh"
# Every step below knows it runs in the gate: a browser suite that cannot
# start a browser fails here instead of skipping (a skipped suite passed
# the gate green while it checked nothing; @inite/inbox-ui's layer tests,
# the layout probe's fixtures). Products' own browser tests read it too.
export INITE_GATE=1
trap family_release EXIT
trap 'exit 130' INT TERM

# The deploy's Node, the major .nvmrc names (family/node.sh): a test that
# passes on another Node can fail the deploy (inite.food, 22.11.2026).
. "$here/family/node.sh"
family_node || exit 1

# Every step below needs the packages (and lint needs ESLint). Without them a
# step can fail on a stack trace or, worse, find nothing to run and pass.
$std ready || exit 1
heavy=$($std gate-config heavy)

if [ "$scope" = commit ]; then
  # The staged files, for lint and for the tests they reach. Exported, so a
  # repo's own command can read them as "$GATE_STAGED".
  GATE_STAGED=$(git diff --cached --name-only --diff-filter=ACMR | tr '\n' ' ' | sed 's/ *$//')
  export GATE_STAGED
  if [ -z "$GATE_STAGED" ]; then
    echo "── nothing staged: standards only"
  else
    run_cmd lint "$($std command lint-staged)" lint-staged
    run_step typecheck
    run_cmd test "$($std command test-related)" test-related
  fi
else
  run_step lint
  run_step typecheck
  run_step test
fi
if [ "${GATE_BUILD:-0}" = 1 ]; then
  run_step build
  # The rendered layout, after the build, on the repo's own `next start`
  # (`inite-standards layout --gate`): the core devices and scenes, held to
  # .inite/layout-baseline.json. A repo opts in with .inite/layout-routes.json.
  if [ -f .inite/layout-routes.json ]; then
    group "layout"
    family_lane heavy "layout of gate ($scope)"
    $std layout --gate --against "$ref" || { endgroup; echo "✗ gate: layout failed" >&2; exit 1; }
    endgroup
  else
    echo "── layout: no .inite/layout-routes.json, skipped (a repo opts in by adding it)"
  fi
fi
group "standards"
family_lane light "standards of gate ($scope)"
$std check --against "$ref"
endgroup
family_lane none
