#!/usr/bin/env bash
# Several PRs of one family repo through the gate once, together.
#
#   sh scripts/family.sh standards queue 41 42 43             queue, gate here, merge
#   sh scripts/family.sh standards queue --no-merge 41 42 43  queue and gate, merge by hand
#   sh scripts/family.sh standards queue --dry 41 42 43       which merge cleanly; push nothing
#   ... --repo inite-ai/strateg                               another repo than the one you stand in
#   ... --ci                                                  wait for GitHub's checks instead of gating here
#   ... --timeout 90                                          minutes to wait for those checks (default 90)
#
# WHY. 16.11.2026 a script merged about a hundred PRs one by one and called
# `gh pr update-branch` on each whenever main moved: every merge sent every
# remaining PR through the full CI again, and the org hit its Actions spending
# cap. N PRs cost N + (N-1) + ... runs that way; a queue costs one.
#
# The queue is one branch: the default branch, then each PR merged onto it in
# the order given (a merge commit per PR, so each PR's commits stay its own).
# It is opened as its own PR and gated once: by default on this machine
# (family/pr-gate.sh, the `gate` status main requires), with --ci by the
# repo's checks on GitHub (a repo that has not moved its gate here yet). When
# it is green it is merged. GitHub marks a PR merged when its head lands
# through the queue's merge; one it does not is closed with a pointer.
#
# A PR that does not merge cleanly onto the ones before it, is not open, or
# targets another branch is left out and named, in the queue PR's body and at
# the end of the run; the rest go on. The run exits 3 when anything was left
# out, even if the queue merged. Never `update-branch` the ones left out one by
# one: queue them again after this one lands.
#
# When main moved while the gate ran (main requires an up-to-date head), the
# queue takes main in and gates once more (up to three times): one more run
# for the whole queue, not one per PR.
#
# Same idea as initeai-landing's scripts/gate-queue.sh.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)

usage() {
  echo "usage: sh scripts/family.sh standards queue [--repo owner/name] [--dry] [--no-merge] [--ci] [--timeout MIN] PR..." >&2
  exit 2
}

repo=""
dry=0
merge=1
local_gate=1
timeout=90
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || usage; repo="$2"; shift 2 ;;
    --dry) dry=1; shift ;;
    --no-merge) merge=0; shift ;;
    --ci) local_gate=0; shift ;;
    --timeout) [ $# -ge 2 ] || usage; timeout="$2"; shift 2 ;;
    -h | --help) usage ;;
    --*) usage ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || usage
for pr in "$@"; do
  case "$pr" in '' | *[!0-9]*) echo "queue: not a PR number: $pr" >&2; exit 2 ;; esac
done
case "$timeout" in '' | *[!0-9]*) echo "queue: --timeout takes minutes" >&2; exit 2 ;; esac

poll="${FAMILY_QUEUE_POLL:-30}"
[ -n "$repo" ] || repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)
base=$(gh repo view "$repo" --json defaultBranchRef -q .defaultBranchRef.name)

work=$(mktemp -d "${TMPDIR:-/tmp}/family-queue.XXXXXX")
trap 'rm -rf "$work"' EXIT
# A clone of its own: the queue never touches the checkout you stand in.
# Blobs come on demand, so a big repo clones in seconds.
if [ -n "${FAMILY_QUEUE_REMOTE:-}" ]; then
  git clone -q --filter=blob:none --no-checkout "$FAMILY_QUEUE_REMOTE" "$work/repo"
else
  gh repo clone "$repo" "$work/repo" -- -q --filter=blob:none --no-checkout
fi
cd "$work/repo"
git fetch -q origin "$base"
branch="queue/$(date -u +%Y%m%d-%H%M)-$(printf '%s-' "$@" | sed 's/-$//')"
git checkout -q -B "$branch" "origin/$base"

taken=()
left=()
listed=""
leftout=""
for pr in "$@"; do
  IFS=$'\t' read -r state prbase title < <(gh pr view "$pr" --repo "$repo" --json state,baseRefName,title -q '[.state,.baseRefName,.title]|@tsv')
  if [ "$state" != OPEN ]; then
    left+=("$pr"); leftout+="- #$pr $title: $(printf '%s' "$state" | tr '[:upper:]' '[:lower:]'), not open"$'\n'; continue
  fi
  if [ "$prbase" != "$base" ]; then
    left+=("$pr"); leftout+="- #$pr $title: targets $prbase, not $base"$'\n'; continue
  fi
  if ! git fetch -q origin "+refs/pull/$pr/head:refs/queue/$pr"; then
    left+=("$pr"); leftout+="- #$pr $title: its head could not be fetched"$'\n'; continue
  fi
  if git merge -q --no-ff --no-edit -m "queue: #$pr $title" "refs/queue/$pr" >/dev/null 2>&1; then
    taken+=("$pr")
    listed+="- #$pr $title"$'\n'
  else
    files=$(git diff --name-only --diff-filter=U | paste -sd ' ' -)
    git merge --abort >/dev/null 2>&1 || true
    left+=("$pr")
    leftout+="- #$pr $title: conflicts in ${files:-(no file named; see git merge)}"$'\n'
  fi
done

report() {
  echo
  if [ "${#taken[@]}" -gt 0 ]; then
    echo "in the queue (${#taken[@]}):"
    printf '%s' "$listed"
  fi
  if [ "${#left[@]}" -gt 0 ]; then
    echo "LEFT OUT (${#left[@]}):"
    printf '%s' "$leftout"
    echo "Queue them again once this lands; do not update-branch them one by one."
  fi
}

if [ "${#taken[@]}" -eq 0 ]; then
  report >&2
  echo "queue: nothing merges cleanly; nothing pushed" >&2
  exit 1
fi
if [ "$dry" = 1 ]; then
  report
  echo "queue: --dry, nothing pushed"
  [ "${#left[@]}" -eq 0 ] || exit 3
  exit 0
fi

git push -q -u origin "$branch"
list=$(printf '#%s ' "${taken[@]}")
list="${list% }"
title="queue: $list"
text=$(printf 'One gate for these PRs, merged onto %s in this order (family queue, inite-shared devops/standards/family/queue.sh):\n\n%s\nEach was reviewed on its own PR; this one exists so the gate runs once for all of them.' "$base" "$listed")
if [ "${#left[@]}" -gt 0 ]; then
  title+=" (left out: $(printf '#%s ' "${left[@]}" | sed 's/ $//'))"
  text+=$(printf '\n\n**Left out**, not in this queue:\n\n%s\nQueue them again once this lands.' "$leftout")
fi
queue=$(gh pr create --repo "$repo" --base "$base" --head "$branch" --title "$title" --body "$text" | tail -1 | sed 's#.*/##')
echo "queue PR #$queue: $list"

# Which checks decide: the ones main requires, or every check when main
# requires none.
required=$(gh api "repos/$repo/branches/$base/protection/required_status_checks" -q '.contexts | length' 2>/dev/null || echo 0)
only=()
if [ "$required" -gt 0 ] 2>/dev/null; then only=(--required); fi

# 0 green, 1 red, 2 out of time; 4 behind the base (the local gate refuses it).
gate_here() {
  local verdict
  for _ in 1 2 3 4 5; do
    verdict=0
    (cd "$work/repo" && bash "$here/family/pr-gate.sh" "$queue" --repo "$repo") || verdict=$?
    case "$verdict" in
      0) return 0 ;;
      10) return 4 ;;
      11) sleep "$poll" ;;
      *) return 1 ;;
    esac
  done
  return 2
}

wait_ci() {
  if [ "$local_gate" = 1 ]; then
    gate_here
    return
  fi
  local deadline buckets
  deadline=$(($(date +%s) + timeout * 60))
  while :; do
    buckets=$(gh pr checks "$queue" --repo "$repo" ${only[@]+"${only[@]}"} --json bucket -q '[.[].bucket] | join(" ")' 2>/dev/null || true)
    if [ -n "$buckets" ]; then
      case " $buckets " in
        *" fail "* | *" cancel "*) return 1 ;;
        *" pending "*) ;;
        *) return 0 ;;
      esac
    fi
    [ "$(date +%s)" -lt "$deadline" ] || return 2
    sleep "$poll"
  done
}

verdict=1
for attempt in 1 2 3; do
  set +e
  wait_ci
  ci=$?
  set -e
  if [ "$ci" = 4 ]; then
    git fetch -q origin "$base"
    if ! git merge -q --no-ff --no-edit -m "queue: $base moved while #$queue waited for the gate" "origin/$base" >/dev/null 2>&1; then
      files=$(git diff --name-only --diff-filter=U | paste -sd ' ' -)
      git merge --abort >/dev/null 2>&1 || true
      echo "queue PR #$queue no longer merges with $base (conflicts in ${files:-?}). Close it and queue again." >&2
      report >&2
      exit 1
    fi
    git push -q origin "$branch"
    echo "queue PR #$queue: $base moved; took it in, gating once more"
    continue
  fi
  if [ "$ci" = 1 ]; then
    echo "queue PR #$queue: the gate is red. Nothing merged; the PRs stay open. Fix, then queue again." >&2
    report >&2
    exit 1
  fi
  if [ "$ci" = 2 ]; then
    echo "queue PR #$queue: no verdict (checks still running after $timeout min, or GitHub kept lagging the push). Merge it when green: gh pr merge $queue --repo $repo --merge" >&2
    report >&2
    exit 1
  fi
  if [ "$merge" = 0 ]; then
    echo "queue PR #$queue: the gate is green. Merge it: gh pr merge $queue --repo $repo --merge"
    report
    [ "${#left[@]}" -eq 0 ] || exit 3
    exit 0
  fi
  if gh pr merge "$queue" --repo "$repo" --merge >/dev/null; then
    verdict=0
    break
  fi
  # Refused: most often main moved and main requires an up-to-date head.
  git fetch -q origin "$base"
  if git merge-base --is-ancestor "origin/$base" HEAD; then
    echo "queue PR #$queue: green but GitHub refused the merge, and the queue is not behind $base. See the PR." >&2
    report >&2
    exit 1
  fi
  if ! git merge -q --no-ff --no-edit -m "queue: $base moved while #$queue ran" "origin/$base" >/dev/null 2>&1; then
    files=$(git diff --name-only --diff-filter=U | paste -sd ' ' -)
    git merge --abort >/dev/null 2>&1 || true
    echo "queue PR #$queue no longer merges with $base (conflicts in ${files:-?}). Close it and queue again." >&2
    report >&2
    exit 1
  fi
  git push -q origin "$branch"
  echo "queue PR #$queue: $base moved; took it in, gating once more"
  sleep "$poll"
done
if [ "$verdict" != 0 ]; then
  echo "queue PR #$queue: $base kept moving through $attempt runs. Merge it when $base is quiet." >&2
  report >&2
  exit 1
fi

for pr in "${taken[@]}"; do
  [ "$(gh pr view "$pr" --repo "$repo" --json state -q .state)" = MERGED ] && continue
  gh pr close "$pr" --repo "$repo" --comment "Merged to $base in #$queue (family queue)." >/dev/null
done
echo "merged #$queue: $list"
report
[ "${#left[@]}" -eq 0 ] || exit 3
