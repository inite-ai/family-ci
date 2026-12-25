#!/bin/sh
# The INITE family's shared tooling, at the head of inite-shared's main.
# Every family repo carries this file as scripts/family.sh, byte for byte:
# `inite-standards check` fails when it differs from
# inite-shared/devops/standards/family/family.sh. Change it there.
#
#   sh scripts/family.sh gate [ref]     the checks: lint, typecheck, test, standards
#   sh scripts/family.sh lint           eslint, errors held to .inite/lint-baseline.json
#   sh scripts/family.sh release [...]  a CalVer GitHub release, which is what deploys
#   sh scripts/family.sh standards ...  the conformance CLI (inite-standards)
#
# The tools come from inite-shared at the head of its main, fetched with the
# gh CLI into ~/.cache/inite-family/<sha>; offline, the newest cached copy is
# used. INITE_FAMILY_DIR points at a checkout of devops/standards instead
# (CI sets it to the copy the runner downloaded with the shared workflow).
#
# A copy is used only when it is whole: its marker, .complete, is written
# last and lists the files the MANIFEST named, and each of them is there and
# not empty. Each fetch fills a directory of its own and publishes it with a
# symlink, made in one step, so two sessions fetching the same commit cannot
# mix their files (16.11.2026: they shared one .tmp, a copy was left without
# family/gate.sh, and the gate passed having run nothing). A tool that is
# not there stops with an error, never a pass.
set -e
tool="${1:-}"
[ $# -gt 0 ] && shift

die() { echo "family: $*" >&2; exit 2; }

# A copy is whole when its marker lists the files and each one is there.
whole() {
  [ -s "$1/.complete" ] || return 1
  while IFS= read -r f; do
    [ -z "$f" ] || [ -s "$1/$f" ] || return 1
  done <"$1/.complete"
  for f in family/gate.sh family/release.sh bin/inite-standards.mjs; do
    [ -s "$1/$f" ] || return 1
  done
  [ -d "$1/lib" ]
}

# Fetch commit $1 into a directory of its own, check it, then publish it as
# $cache/$1. Of two sessions on the same commit one publishes, the other
# drops its copy and uses the winner's.
fetch() {
  want="$1"
  tmp=$(mktemp -d "$cache/.fetch-$want.XXXXXX") || return 1
  files=$(gh api -H 'Accept: application/vnd.github.raw' "repos/inite-ai/inite-shared/contents/devops/standards/MANIFEST?ref=$want" 2>/dev/null) || files=""
  [ -n "$files" ] || { rm -rf "$tmp"; return 1; }
  for f in $files; do
    case "$f" in /* | *..*) rm -rf "$tmp"; return 1 ;; esac
    mkdir -p "$tmp/$(dirname "$f")"
    gh api -H 'Accept: application/vnd.github.raw' "repos/inite-ai/inite-shared/contents/devops/standards/$f?ref=$want" >"$tmp/$f" 2>/dev/null || { rm -rf "$tmp"; return 1; }
  done
  printf '%s\n' $files >"$tmp/.complete"
  whole "$tmp" || { rm -rf "$tmp"; return 1; }
  if [ -e "$cache/$want" ] || [ -L "$cache/$want" ]; then
    if whole "$cache/$want"; then rm -rf "$tmp"; return 0; fi
    # Not whole (an older fetch's, or one cut short): set it aside.
    aside="$cache/.stale-$want.$$"
    mv "$cache/$want" "$aside" 2>/dev/null || true
    rm -rf "$aside"
  fi
  name=${tmp##*/}
  ln -s "$name" "$cache/$want" 2>/dev/null || true
  [ "$(readlink "$cache/$want" 2>/dev/null)" = "$name" ] && return 0
  # Lost the race. If a real directory won, ln put our link inside it.
  [ -L "$cache/$want/$name" ] && rm -f "$cache/$want/$name"
  rm -rf "$tmp"
  whole "$cache/$want"
}

# The newest whole copy in the cache, by when its marker was last touched.
newest_whole() {
  ls -t "$cache"/*/.complete 2>/dev/null | while IFS= read -r m; do
    d=${m%/.complete}
    n=${d##*/}
    case "$n" in '' | *[!0-9a-f]*) continue ;; esac
    if whole "$d"; then echo "$n"; break; fi
  done
}

dir="${INITE_FAMILY_DIR:-}"
if [ -z "$dir" ]; then
  cache="${XDG_CACHE_HOME:-$HOME/.cache}/inite-family"
  mkdir -p "$cache"
  newest=$(newest_whole)
  fresh=""
  # Ask for main's head at most every ten minutes.
  if [ -n "$newest" ] && [ -n "$(find "$cache/$newest/.complete" -mmin -10 2>/dev/null)" ]; then
    fresh="$newest"
  fi
  if [ -z "$fresh" ]; then
    sha=$(gh api repos/inite-ai/inite-shared/commits/main -H 'Accept: application/vnd.github.sha' 2>/dev/null || true)
    case "$sha" in *[!0-9a-f]*) sha="" ;; esac
    if [ -n "$sha" ] && ! whole "$cache/$sha"; then
      fetch "$sha" || fetch "$sha" || true
    fi
    if [ -n "$sha" ] && whole "$cache/$sha"; then
      touch "$cache/$sha/.complete"
      fresh="$sha"
    elif [ -n "$newest" ]; then
      echo "family: could not fetch inite-shared at main's head; using the cached tools from ${newest%"${newest#???????}"}" >&2
      fresh="$newest"
    else
      die "cannot fetch inite-shared/devops/standards (gh auth login, or set INITE_FAMILY_DIR)."
    fi
  fi
  # The real path: a later fetch may move the link, not this run's tools.
  dir=$(cd "$cache/$fresh" && pwd -P) || die "the cached tools at $cache/$fresh are gone."
fi
export INITE_FAMILY_DIR="$dir"

# The tool must be there: a missing or empty one is an error, never a pass.
need() {
  [ -s "$dir/$1" ] || die "no $1 in $dir (an incomplete copy?); '$tool' did not run. Remove that directory and run again, or point INITE_FAMILY_DIR at devops/standards."
}
case "$tool" in
  gate) need family/gate.sh; exec sh "$dir/family/gate.sh" "$@" ;;
  release) need family/release.sh; exec bash "$dir/family/release.sh" "$@" ;;
  lint) need bin/inite-standards.mjs; exec node "$dir/bin/inite-standards.mjs" lint "$@" ;;
  standards) need bin/inite-standards.mjs; exec node "$dir/bin/inite-standards.mjs" "$@" ;;
  *) echo "usage: sh scripts/family.sh gate|lint|release|standards [args]" >&2; exit 2 ;;
esac
