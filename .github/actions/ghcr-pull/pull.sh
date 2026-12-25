#!/usr/bin/env bash
# Pulls private family images on the shared host with a short-lived token and
# leaves no login behind (the ghcr-pull action; deploy-compose.yml).
#
#   PULL_IMAGES  references, whitespace separated: ghcr.io/inite-ai/<name>:<tag>
#   PULL_TOKEN   the job's GITHUB_TOKEN (packages: read)
#   PULL_USER    any name; ghcr.io reads the token
#
# The token is written to a Docker config directory of this run's own
# (`docker --config`), removed when the script ends, however it ends. There
# is no `docker login` and no `docker logout`: with a config that names no
# credentials the CLI picks the machine's credential store (pass,
# secretservice, a keychain) by itself, and a login there, and the logout
# after it, would replace and then erase the machine's own ghcr.io login. A
# config that carries its `auths` is read as it is. So the host's
# ~/.docker/config.json and its credential store are never read or written:
#   - a host that never logged in to ghcr.io needs nothing prepared;
#   - two deploys at once cannot overwrite each other's ghcr.io login (one
#     credential per registry is all a shared config holds);
#   - a failed step leaves no token on the disk.
# The daemon the host's current Docker context points at is kept (a context
# lives in the config directory this script steps around).
#
# Only ghcr.io/inite-ai/ is pulled here: a third-party image keeps coming
# from where it lives, by the deploy's own `docker pull` or compose.
set -euo pipefail

: "${PULL_IMAGES:?PULL_IMAGES is required}"
: "${PULL_TOKEN:?PULL_TOKEN is required (the job needs permissions: packages: read)}"
REGISTRY=ghcr.io
OWNER="${PULL_OWNER:-inite-ai}"

refs=()
for ref in $PULL_IMAGES; do
  case "$ref" in
    "$REGISTRY/$OWNER"/*:* | "$REGISTRY/$OWNER"/*@sha256:*) ;;
    "$REGISTRY/$OWNER"/*) echo "::error::$ref has no tag: name the commit"; exit 1 ;;
    *) echo "::error::$ref is not in $REGISTRY/$OWNER: this step pulls the family's private images only"; exit 1 ;;
  esac
  case "$ref" in *:latest | *:main | *:buildcache) echo "::error::$ref is not a deployable tag: name the commit"; exit 1 ;; esac
  refs+=("$ref")
done
[ "${#refs[@]}" -gt 0 ] || { echo "::error::no image to pull"; exit 1; }

if [ -z "${DOCKER_HOST:-}" ]; then
  host=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)
  [ -z "$host" ] || export DOCKER_HOST="$host"
fi

cfg=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ghcr-pull.XXXXXX")
chmod 700 "$cfg"
trap 'rm -rf "$cfg"' EXIT

# printf is the shell's own: the token is on no command line.
auth=$(printf '%s:%s' "${PULL_USER:-x-access-token}" "$PULL_TOKEN" | base64 | tr -d '\n')
(umask 077; printf '{"auths":{"%s":{"auth":"%s"}}}\n' "$REGISTRY" "$auth" > "$cfg/config.json")
unset PULL_TOKEN auth

status=0
for ref in "${refs[@]}"; do
  if docker --config "$cfg" pull -q "$ref" >/dev/null; then
    echo "✓ pulled $ref"
  else
    echo "::error::could not pull $ref. Either the tag was not pushed, or the job's token may not read the package: the job needs permissions: packages: read, and a package is read by the repository whose workflow pushed it; for another repository's package, grant this one Read in the package's settings (Manage Actions access)."
    status=1
  fi
done
exit "$status"
