#!/bin/sh
# The family's timer: a sidecar beside the app on its own host calls the app's
# own endpoints on a schedule, over the compose network, with the secret the
# app already holds. It replaces the GitHub Actions workflows that curled the
# public site on a cron (owner, 17.11.2026: the org hit its Actions spending
# cap; a curl every fifteen minutes is about 2 900 billed minutes a month).
#
# Every repo with timers carries this file as scripts/family-cron.sh, byte for
# byte (rule `family-cron`; change it in inite-shared/devops/standards/cron).
# The deploy copies it to /opt/projects/<app>/family-cron.sh and starts:
#
#   <app>-cron:
#     image: curlimages/curl:8.22.0@sha256:58adaa4e8dca9c988bae2aba4ab3434a0bb2da16bbe3f92dec39ec7785166777
#     restart: unless-stopped
#     init: true                 # reaps the finished calls
#     entrypoint: ["sh", "/family-cron.sh"]
#     volumes: ["/opt/projects/<app>/family-cron.sh:/family-cron.sh:ro"]
#     environment:
#       CRON_APP: <app>
#       CRON_BASE: http://<app service>:<port>
#       CRON_SECRET: the app's own
#       CRON_JOBS: |
#         */15 * * * * email-sweep POST /api/cron/email-sweep
#     networks: [the app's network]
#
# CRON_JOBS: one job a line, `min hour day month weekday name METHOD path`,
#   UTC. A field is *, n, a-b, a,b,c or any of them /step; weekday 0-7, 0
#   and 7 Sunday. Day and weekday must both match (not cron's either-or).
#   Blank lines and lines starting with # are skipped.
# CRON_AUTH: how the secret travels. `bearer` (default) sends
#   `Authorization: Bearer <secret>`; any other value is a header name
#   (`x-cron-secret` sends `x-cron-secret: <secret>`).
# CRON_TIMEOUT: seconds a call may take (default 120).
# TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID: optional. The chat hears when a job
#   starts failing and when it answers again, not every failed tick.
#
# A job still running when its next tick comes is skipped, not doubled. A
# 2xx is success; anything else, or no answer, is a failure, logged with
# the first 300 bytes of the answer (`docker logs <app>-cron`). Secrets
# never reach a process list: curl reads the header and the bot's URL from
# files under a private temporary directory.
set -u

APP=${CRON_APP:-app}
BASE=${CRON_BASE:-}
TIMEOUT=${CRON_TIMEOUT:-120}
log() { printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$APP" "$*"; }

# A number without leading zeros: `08` is not octal here.
num() {
  n=$1
  while [ "${#n}" -gt 1 ] && [ "${n#0}" != "$n" ]; do n=${n#0}; done
  printf '%s' "$n"
}

# field_ok SPEC VALUE LOW HIGH: does VALUE match one cron field.
field_ok() {
  spec=$1 v=$(num "$2") low=$3 high=$4
  old=$IFS
  IFS=,
  set -f
  for part in $spec; do
    step=1 range=$part
    case $part in */*) step=$(num "${part#*/}") range=${part%/*} ;; esac
    case $range in
      '*') lo=$low hi=$high ;;
      *-*) lo=$(num "${range%-*}") hi=$(num "${range#*-}") ;;
      *) lo=$(num "$range") hi=$lo
        [ "$step" = 1 ] || hi=$high ;;
    esac
    case "$lo$hi$step" in *[!0-9]*) continue ;; esac
    [ "$step" -gt 0 ] || continue
    if [ "$v" -ge "$lo" ] && [ "$v" -le "$hi" ] && [ $(((v - lo) % step)) -eq 0 ]; then
      IFS=$old
      set +f
      return 0
    fi
  done
  IFS=$old
  set +f
  return 1
}

# due M H DOM MON DOW minute hour day month weekday
due() {
  field_ok "$1" "$6" 0 59 && field_ok "$2" "$7" 0 23 && field_ok "$3" "$8" 1 31 && field_ok "$4" "$9" 1 12 &&
    { field_ok "$5" "${10}" 0 7 || { [ "${10}" = 0 ] && field_ok "$5" 7 0 7; }; }
}

# `sh family-cron.sh due "<5 fields>" "<minute hour day month weekday>"`:
# exit 0 when the schedule is due then (the tests' door, and a quick check).
if [ "${1:-}" = due ]; then
  # shellcheck disable=SC2086
  set -f; set -- $2 $3; set +f
  due "$@"
  exit
fi

DIR=$(mktemp -d)
chmod 700 "$DIR"

[ -n "$BASE" ] || { log "CRON_BASE is empty: nothing to call"; exit 1; }
[ -n "${CRON_SECRET:-}" ] || { log "CRON_SECRET is empty: the app refuses every call"; exit 1; }
[ -n "${CRON_JOBS:-}" ] || { log "CRON_JOBS is empty: nothing to run"; exit 1; }

case "${CRON_AUTH:-bearer}" in
  bearer | Bearer) printf 'Authorization: Bearer %s\n' "$CRON_SECRET" >"$DIR/auth" ;;
  *) printf '%s: %s\n' "$CRON_AUTH" "$CRON_SECRET" >"$DIR/auth" ;;
esac
TELL=0
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ]; then
  printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" >"$DIR/tg"
  TELL=1
fi

tell() {
  [ "$TELL" = 1 ] || return 0
  curl -sS -o /dev/null --max-time 20 -K "$DIR/tg" \
    --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=$1" || log "telegram: not sent"
}

run() {
  name=$1 method=$2 path=$3
  if ! mkdir "$DIR/run.$name" 2>/dev/null; then
    log "$name: the last run is still going, this tick skipped"
    return 0
  fi
  code=$(curl -sS -o "$DIR/body.$name" -w '%{http_code}' --max-time "$TIMEOUT" \
    -X "$method" -H "@$DIR/auth" "$BASE$path" 2>"$DIR/err.$name") || code=${code:-000}
  answer=$(head -c 300 "$DIR/body.$name" 2>/dev/null | tr '\n' ' ')
  [ -s "$DIR/err.$name" ] && answer="$answer $(head -c 200 "$DIR/err.$name" | tr '\n' ' ')"
  before=$(cat "$DIR/state.$name" 2>/dev/null || echo ok)
  case $code in
    2??)
      log "$name: $code $answer"
      echo ok >"$DIR/state.$name"
      [ "$before" = fail ] && tell "$APP: $name answers again ($method $path, $code)"
      ;;
    *)
      log "$name: FAILED $code $answer"
      echo fail >"$DIR/state.$name"
      [ "$before" = fail ] || tell "$APP: $name failed ($method $path): $code $answer"
      ;;
  esac
  rmdir "$DIR/run.$name"
}

jobs=$(printf '%s\n' "$CRON_JOBS" | grep -v '^[[:space:]]*\(#\|$\)')
log "started: $(printf '%s\n' "$jobs" | wc -l | tr -d ' ') jobs against $BASE, UTC"
printf '%s\n' "$jobs" | while read -r line; do log "  $line"; done

last=""
while :; do
  sleep $((60 - $(num "$(date -u +%S)")))
  now=$(date -u '+%M %H %d %m %w')
  [ "$now" = "$last" ] && continue
  last=$now
  # shellcheck disable=SC2086
  set -- $now
  mi=$(num "$1") ho=$(num "$2") da=$(num "$3") mo=$(num "$4") wd=$(num "$5")
  printf '%s\n' "$jobs" | while read -r m h dom mon dow name method path _; do
    [ -n "$path" ] || { log "bad line: $m $h $dom $mon $dow $name $method"; continue; }
    if due "$m" "$h" "$dom" "$mon" "$dow" "$mi" "$ho" "$da" "$mo" "$wd"; then
      run "$name" "$method" "$path" &
    fi
  done
done
