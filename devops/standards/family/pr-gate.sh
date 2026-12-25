#!/usr/bin/env bash
# The PR gate, on the developer's machine: the full family gate on a PR's
# exact head in a clean worktree, then the verdict on GitHub as the `gate`
# commit status. Main requires `gate` (not an Actions job) once a repo has
# moved here; the release gate takes a green `gate` as it took a green `ci`.
#
#   sh scripts/family.sh gate 41               PR 41 of the repo you stand in
#   sh scripts/family.sh gate pr               the PR of the current branch
#   ... --repo inite-ai/strateg                another repo (run it from that repo's checkout or a clone)
#   ... --no-status                            run it, tell GitHub nothing (or INITE_GATE_NO_STATUS=1)
#   ... --hotfix                               a production fix: its heavy steps go ahead of the normal
#                                              runs waiting (or INITE_GATE_HOTFIX=1); never ahead of the
#                                              one running, and every check runs the same
#   sh scripts/family.sh gate --ref main       a branch's head instead of a PR (main as it is now):
#                                              the same steps, never a status; the secret scan reads
#                                              the tracked tree, as there are no PR commits to read
#
# WHY. 17.11.2026 the org hit its Actions spending cap: every PR of every
# family repo installed, linted, typed, tested and built on GitHub, and every
# update-branch did it again. initeai-landing had gated on the owner's machine
# since 21.10.2026 (scripts/gate.sh, status `gate`); the family now does the
# same (owner, 30.09.2026: what can run locally lives in hooks and scripts).
#
# What it runs, in a worktree of the PR head (never your working copy: your
# unsaved files cannot fail it, and nothing uncommitted can make it pass):
#   1. submodules (from your checkout's copy where there is one), a frozen
#      install from the lockfile (pnpm, npm, yarn; Python: a venv from
#      requirements*.txt);
#   2. .inite/standards.json "gate": a throwaway Postgres or the repo's own
#      compose test services, the env, the prepare command;
#   3. family/gate.sh in full scope: lint, typecheck, test, [build], standards
#      against the PR's base;
#   4. e2e and the other checks the repo names ("also": what its other PR
#      workflows ran);
#   5. the secret scan (gitleaks over the PR's own commits, as CI did) and the
#      dependency audit (High/Critical in what ships).
# Two heavy runs at most on the machine (family/lock.sh): each step runs in
# its lane, a heavy slot held for the heavy steps only (prepare, the build,
# the full test suite, e2e, the `also` steps, unless the repo's gate config
# says otherwise), in order of arrival, a hotfix first; the install, lint,
# typecheck, standards, the secret scan and the audit run beside them.
# The `gate` status is set only here, after every step passed on that commit.
# Never set it by hand.
#
# Exit 10: the PR is behind its base (update it, gate again); 11: GitHub has
# not caught up with a push yet. family/queue.sh answers both for its branch.
set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
std="node $here/bin/inite-standards.mjs"
export INITE_FAMILY_DIR="$here"

usage() {
  echo "usage: sh scripts/family.sh gate <PR>|pr|--ref <branch> [--repo owner/name] [--no-status] [--hotfix]" >&2
  exit 2
}

repo=""
pr=""
ref=""
report=1
[ -n "${INITE_GATE_NO_STATUS:-}" ] && report=0
while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || usage; repo="$2"; shift 2 ;;
    --no-status) report=0; shift ;;
    --hotfix) export INITE_GATE_HOTFIX=1; shift ;;
    --ref) [ $# -ge 2 ] || usage; ref="$2"; shift 2 ;;
    -h | --help) usage ;;
    --*) usage ;;
    *)
      case "$1" in '' | *[!0-9]*) echo "gate: not a PR number: $1" >&2; exit 2 ;; esac
      [ -z "$pr" ] || usage
      pr="$1"; shift ;;
  esac
done

if [ -n "$ref" ]; then
  [ -z "$pr" ] || usage
  # A branch is not a PR: nothing on GitHub waits for its verdict, and a
  # `gate` status on main's head would satisfy a PR that never ran.
  report=0
  case "$ref" in -* | *..* | *[!A-Za-z0-9._/-]*) echo "gate: not a branch name: $ref" >&2; exit 2 ;; esac
fi

root=$(git rev-parse --show-toplevel)
[ -n "$repo" ] || repo=$(cd "$root" && gh repo view --json nameWithOwner -q .nameWithOwner)
given="$pr"
if [ -n "$ref" ]; then
  tag="ref-$(printf '%s' "$ref" | tr / -)"
  what="$repo@$ref"
else
  [ -n "$pr" ] || pr=$(cd "$root" && gh pr view --json number -q .number)
  tag="$pr"
  what="$repo#$pr"
fi

started=$(date +%s)
# The lanes (family/lock.sh): taken step by step below, never for the whole
# run. A step that waits for the heavy lane waits after "is it behind its
# base" was asked; main moving meanwhile is the same as main moving during
# the run, and the merge asks for an up-to-date head again.
. "$here/family/lock.sh"
case "${INITE_GATE_HOTFIX:-}" in '' | 0) ;; *) echo "gate: hotfix: the heavy steps of $what go ahead of the normal runs waiting; every check runs the same." ;; esac

wt=""
box=""
pg=""
compose=""
said=""
cleanup() {
  set +e
  # Stopped between pending and a verdict (an error, ^C): never leave it pending.
  if [ "$said" = pending ]; then status failure "family gate stopped on ${sha:0:8}" 2>/dev/null; fi
  # deploy-owns: $compose is this run's own throwaway project (inite-gate-<pid>), on the developer's machine
  if [ -n "$compose" ]; then docker compose -p "$compose" down -v --remove-orphans >/dev/null 2>&1; fi
  if [ -n "$pg" ]; then docker rm -f "$pg" >/dev/null 2>&1; fi
  if [ -n "$box" ]; then
    [ -z "$wt" ] || git -C "$root" worktree remove --force "$wt" >/dev/null 2>&1
    rm -rf "$box"
    git -C "$root" worktree prune >/dev/null 2>&1
  fi
  git -C "$root" update-ref -d "refs/gate/$tag" >/dev/null 2>&1
  family_release
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [ -n "$ref" ]; then
  base="$ref"
  git -C "$root" fetch -q origin "$ref" "+refs/heads/$ref:refs/gate/$tag" || { echo "gate: no branch $ref on origin." >&2; exit 1; }
  sha=$(git -C "$root" rev-parse "refs/gate/$tag")
  api_sha="$sha"
  given="$ref"
else
IFS=$'\t' read -r api_sha base state < <(gh pr view "$pr" --repo "$repo" --json headRefOid,baseRefName,state -q '[.headRefOid,.baseRefName,.state]|@tsv')
[ "$state" = OPEN ] || { echo "gate: PR #$pr is $state, not open." >&2; exit 1; }
git -C "$root" fetch -q origin "$base" "+refs/pull/$pr/head:refs/gate/$tag"
fi
# The commit checked is the one fetched, and it must be the one GitHub names
# as the head now: right after a push either can still be the old one, and a
# status on an old commit gates nothing.
sha=$(git -C "$root" rev-parse "refs/gate/$tag")
if [ "$sha" != "$api_sha" ]; then
  echo "GitHub has not caught up with the push yet (PR head ${api_sha:0:8}, fetched ${sha:0:8}). Run the gate again in a moment."
  exit 11
fi
if [ -z "$given" ] && [ "$(git -C "$root" rev-parse HEAD)" != "$sha" ]; then
  echo "This branch is at $(git -C "$root" rev-parse --short HEAD), PR #$pr at ${sha:0:8}. Push first, then run the gate again."
  exit 1
fi
if ! git -C "$root" merge-base --is-ancestor "origin/$base" "$sha"; then
  echo "PR #$pr is behind $base. Update it (gh pr update-branch $pr --repo $repo), then run the gate again."
  exit 10
fi

status() {
  said="$1"
  [ "$report" = 1 ] || return 0
  gh api -X POST "repos/$repo/statuses/$sha" -f state="$1" -f context=gate -f description="$2" >/dev/null
}

# Durations, for the summary and the status line.
steps=""
t0=0
begin() { t0=$(date +%s); echo; echo "══ $1"; }
done_step() { steps+="  $(printf '%-10s %4ss' "$1" $(($(date +%s) - t0)))"$'\n'; }
fail() {
  echo "✗ gate: $1" >&2
  status failure "family gate failed at $1 on ${sha:0:8}"
  echo "✗ gate failed on $what (${sha:0:8}) at $1 after $(($(date +%s) - started))s."
  exit 1
}

status pending "family gate running on ${sha:0:8}"

begin "checkout ${sha:0:8} ($([ -n "$ref" ] && echo "branch $ref" || echo "PR #$pr, base $base"))"
work="${XDG_CACHE_HOME:-$HOME/.cache}/inite/gate-work"
mkdir -p "$work"
box=$(mktemp -d "$work/$(basename "$repo")-$tag-XXXXXX")
# The checkout's own directory name, when the repo needs one (its "gate"
# workspace, read from the commit itself): content-generator is `figma`
# inside a workspace its install assembles beside it. A repo without the file
# (inite-shared itself) gets the default name instead of a stopped gate.
name=$({ git -C "$root" show "$sha:.inite/standards.json" 2>/dev/null || true; } | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const w=JSON.parse(s).gate?.workspace;process.stdout.write(/^[\w.-]+$/.test(w??"")?w:"")}catch{}})')
wt="$box/${name:-repo}"
git -C "$root" worktree add -q --detach "$wt" "$sha" || fail checkout
if [ -f "$wt/.gitmodules" ]; then
  for p in $(git -C "$wt" config -f .gitmodules --get-regexp '\.path$' | awk '{print $2}'); do
    if [ -e "$root/$p/.git" ]; then
      git -C "$wt" submodule update -q --init --recursive --reference "$root/$p" -- "$p" || fail submodules
    else
      git -C "$wt" submodule update -q --init --recursive -- "$p" || fail submodules
    fi
  done
fi
done_step checkout

cd "$wt"
profile=$($std profile)
# The deploy's Node (.nvmrc), for the install and every step after it (family/node.sh).
. "$here/family/node.sh"
family_node || fail node
pm=$($std pm)
# The steps of the heavy lane, from the commit's own gate config (lib/repo.mjs gateLanes).
heavy=$($std gate-config heavy)
lane() { case " $heavy " in *" $1 "*) echo heavy ;; *) echo light ;; esac; }
step_lane() { family_lane "$(lane "$1")" "$1 of PR gate $what"; }

install=$($std gate-config install)
begin "install ($profile, $pm${install:+: $install})"
step_lane install
if [ -n "$install" ]; then
  sh -c "$install" || fail install
elif [ "$profile" = python ]; then
  # The Python .python-version names, when this machine has it (python3.13).
  want=$(tr -d ' \n' <.python-version 2>/dev/null || true)
  py=python3
  want_mm=$(printf '%s' "$want" | cut -d. -f1-2)
  if [ -n "$want_mm" ] && command -v "python$want_mm" >/dev/null 2>&1; then py="python$want_mm"; fi
  "$py" -m venv .venv || fail install
  for f in requirements.txt requirements-dev.txt; do
    [ -f "$f" ] && { .venv/bin/pip install -q -r "$f" || fail install; }
    # What ships, resolved by this Python before the dev tools join it: the
    # audit reads these pins. pip-audit -r resolves with its own interpreter
    # (brew's: 3.15 on 18.11.2026, where strateg's psycopg-binary pin has no
    # wheel), so it could not audit what the repo actually runs.
    [ "$f" = requirements.txt ] && [ -f "$f" ] && { .venv/bin/pip freeze --exclude-editable >"$box/shipped.txt" || fail install; }
  done
  export PATH="$wt/.venv/bin:$PATH"
  have=$(python -c 'import sys; print("%d.%d" % sys.version_info[:2])')
  [ -z "$want" ] || [ "${want#"$have"}" != "$want" ] || echo "note: .python-version says $want, this machine has no python$want_mm; the gate runs on $have"
elif [ -f pnpm-lock.yaml ]; then
  pnpm install --frozen-lockfile --prefer-offline || fail install
elif [ -f yarn.lock ]; then
  yarn install --frozen-lockfile || fail install
elif [ -f package-lock.json ]; then
  npm ci --prefer-offline --no-audit --no-fund || fail install
else
  echo "no lockfile: nothing to install"
fi
done_step install

# The repo's "gate" config (lib/repo.mjs gateConfig): what its thin ci.yml
# passed the shared workflow.
image=$($std gate-config postgres)
if [ -n "$image" ]; then
  begin "postgres ($image)"
  step_lane postgres
  port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  pg="inite-gate-pg-$$"
  docker run -d --rm --name "$pg" -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=test \
    -p "127.0.0.1:$port:5432" "$image" >/dev/null || fail postgres
  ready=0
  for _ in $(seq 1 60); do
    if docker exec "$pg" pg_isready -U postgres -d test >/dev/null 2>&1; then ready=1; break; fi
    sleep 1
  done
  [ "$ready" = 1 ] || fail postgres
  # pg_isready answers during the image's init restart; one real query is the proof.
  for _ in $(seq 1 30); do docker exec "$pg" psql -U postgres -d test -c 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  export GATE_PG_PORT="$port"
  export GATE_DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:$port/test"
  echo "postgres on 127.0.0.1:$port (\$GATE_DATABASE_URL)"
  done_step postgres
fi
services=$($std gate-config services)
if [ -n "$services" ]; then
  begin "services ($services)"
  step_lane services
  compose="inite-gate-$$"
  docker compose -p "$compose" -f "$services" up -d --wait || fail services
  done_step services
fi
while IFS= read -r line; do
  [ -n "$line" ] || continue
  key="${line%%=*}"
  # A value may name $GATE_DATABASE_URL or $GATE_PG_PORT; the config is the repo's own.
  val=$(eval "printf '%s' \"${line#*=}\"")
  export "$key=$val"
done < <($std gate-config env)

prepare=$($std gate-config prepare)
if [ -n "$prepare" ]; then
  begin "prepare: $prepare"
  step_lane prepare
  sh -c "$prepare" || fail prepare
  done_step prepare
fi

begin "gate (lint, typecheck, test$([ "$($std gate-config build)" = 1 ] && echo ', build'), standards against origin/$base)"
# The gate takes its own lanes, step by step: this run holds none meanwhile.
family_lane none
GATE_SCOPE=full GATE_BUILD="$($std gate-config build)" sh "$here/family/gate.sh" "origin/$base" || fail gate
done_step gate

e2e=$($std gate-config e2e)
if [ -n "$e2e" ]; then
  begin "e2e: $e2e"
  step_lane e2e
  sh -c "$e2e" || fail e2e
  done_step e2e
fi

while IFS=$'\t' read -r step cmd; do
  [ -n "$step" ] || continue
  begin "$step: $cmd"
  step_lane "also.$step"
  sh -c "$cmd" </dev/null || fail "$step"
  done_step "$step"
done < <($std gate-config also)

# A missing tool fails the gate: until 18.11.2026 the secret scan and the
# audit printed a line and passed, and strateg's Python dependencies were
# never audited on a machine without pip-audit. A gate that did not look is
# not a green gate.
need_tool() {
  command -v "$2" >/dev/null 2>&1 || fail "$1 ($2 is not installed, so nothing was checked; install it: $3)"
}

step_lane secrets
if [ -n "$ref" ]; then
  begin "secrets (the tree of $ref)"
  need_tool secrets gitleaks "brew install gitleaks"
  # The tracked files only: the worktree also holds the install (node_modules,
  # .venv), whose test fixtures are full of key-shaped strings. The repo's
  # .gitleaks.toml / .gitleaksignore come along. Values never printed (--redact).
  mkdir "$box/tree" && git -C "$wt" archive "$sha" | tar -x -C "$box/tree" || fail "secrets (could not read the tree)"
  gitleaks dir --redact --no-banner --exit-code 1 "$box/tree" \
    || fail "secrets (a secret-shaped string is in $ref: remove it and rotate it)"
else
  begin "secrets (the PR's own commits)"
  need_tool secrets gitleaks "brew install gitleaks"
  gitleaks git --redact --no-banner --log-opts="origin/$base..$sha" --exit-code 1 . \
    || fail "secrets (a secret-shaped string is in this PR: remove it, rotate it, squash the commit away)"
fi
done_step secrets

# The pins a requirements.txt resolves to under the repo's Python (pip-audit
# -r resolves with its own interpreter, brew's 3.15 on 18.11.2026, where
# strateg's psycopg-binary pin has no wheel). $1 the file, $2 the pins.
pins_of() {
  apy=python3
  want=$(tr -d ' \n' <"$(dirname "$1")/.python-version" 2>/dev/null || tr -d ' \n' <.python-version 2>/dev/null || true)
  want=$(printf '%s' "$want" | cut -d. -f1-2)
  if [ -n "$want" ] && command -v "python$want" >/dev/null 2>&1; then apy="python$want"; fi
  [ -d "$box/audit-venv" ] || "$apy" -m venv "$box/audit-venv" || return 1
  "$box/audit-venv/bin/pip" install -q --dry-run --ignore-installed --report "$box/resolve.json" -r "$1" </dev/null || return 1
  "$box/audit-venv/bin/python" -c 'import json, sys
for i in json.load(open(sys.argv[1]))["install"]: print("%s==%s" % (i["metadata"]["name"], i["metadata"]["version"]))' "$box/resolve.json" >"$2"
}

# Every dependency tree the repo ships (lib/audit.mjs auditRoots): the
# root's, and a marketing site's or a worker's beside it.
begin "dependency audit (High/Critical in what ships)"
step_lane audit
roots=$($std audit-roots) || fail "audit (.inite/standards.json gate.audit)"
if [ "$profile" = python ] && ! printf '%s\n' "$roots" | grep -q "^\.	python$"; then
  fail "audit (a Python repo names what ships in requirements.txt; there is none, so nothing was audited)"
fi
[ -n "$roots" ] || echo "no lockfile or requirements.txt: nothing to audit"
while IFS=$'\t' read -r dir kind; do
  [ -n "$dir" ] || continue
  echo "── $dir ($kind)"
  case "$kind" in
    python)
      need_tool audit pip-audit "pipx install pip-audit, or brew install pip-audit"
      if [ "$dir" = . ] && [ -f "$box/shipped.txt" ]; then
        pins="$box/shipped.txt"
      else
        pins="$box/pins-$(printf '%s' "$dir" | tr / -).txt"
        pins_of "$dir/requirements.txt" "$pins" || fail "audit ($dir/requirements.txt does not resolve)"
      fi
      # .inite/audit-allow.json holds for Python as for npm: an entry in
      # force is passed over by its advisory id; an expired or incomplete
      # one fails here, and a finding nobody listed fails in pip-audit.
      ignores=$($std audit-ignores) || fail "audit (.inite/audit-allow.json)"
      ignore=()
      while IFS= read -r id; do
        [ -n "$id" ] || continue
        echo "allowed until its expiry (.inite/audit-allow.json): $id"
        ignore+=(--ignore-vuln "$id")
      done <<<"$ignores"
      pip-audit -r "$pins" --no-deps --disable-pip --strict --progress-spinner off ${ignore[@]+"${ignore[@]}"} </dev/null || fail "audit ($dir)"
      ;;
    pnpm)
      need_tool audit pnpm "corepack enable, or npm install -g pnpm"
      $std audit --root "$dir" </dev/null || fail "audit ($dir)"
      ;;
    *)
      # yarn's lockfile is audited by npm (lib/audit.mjs runAudit).
      need_tool audit npm "it comes with Node: install Node"
      $std audit --root "$dir" </dev/null || fail "audit ($dir)"
      ;;
  esac
done <<<"$roots"
done_step audit
family_lane none

took=$(($(date +%s) - started))
echo
echo "steps:"
printf '%s' "$steps"
status success "family gate passed on ${sha:0:8} in ${took}s"
if [ "$report" = 1 ]; then note=' Status "gate" set.'; elif [ -n "$ref" ]; then note=' No status set (a branch, not a PR).'; else note=' No status set (--no-status).'; fi
echo "✓ gate passed on $what (${sha:0:8}) in ${took}s.$note"
