# Two lanes for the family gate on this machine, for every family repo,
# checkout, worktree and session (sourced by gate.sh and pr-gate.sh):
#
#   heavy  builds, e2e with a server, big test suites, anything that takes
#          gigabytes: at most INITE_GATE_HEAVY_SLOTS (2) at once on the
#          machine. Slot 1 is ~/.cache/inite/gate.lock, slots 2.. are
#          ~/.cache/inite/gate.lock.heavy/<n>.
#   light  lint, typecheck, install, standards, secrets, audit: beside the
#          heavy runs, at most INITE_GATE_LIGHT_SLOTS (2) at once, so a dozen
#          sessions do not pile up. ~/.cache/inite/gate.lock.light/<n>.
#
# 26.10.2026: three gates at once (25-50 GB a build) filled the owner's
# memory; 16.11.2026 the disk reached 100%. 30.11.2026: the lock was held for
# a whole gate, every repo's gate behind one mkdir and a 10 s poll with no
# order; a break3-frontend PR waited an hour behind three other repos' gates.
# So the heavy lane is held only for a heavy step, the light steps run beside
# it, and the heavy lane goes in order. 01.12.2026: the owner allows two heavy
# runs at once, not three; a second one starts only while the machine has
# INITE_GATE_HEAVY_MIN_FREE_GB (40) of memory free (macOS free + inactive +
# speculative pages, Linux MemAvailable), else it waits as if its slot were
# taken.
#
# Older copies of this file take only gate.lock, with mkdir. Slot 1 being
# that same directory, an old run and new runs together never pass the number
# of slots: a new run counts an old one's gate.lock as a slot taken, and an
# old run waits while a new one holds gate.lock.
#
# Order: a run that wants a heavy slot writes a ticket in gate.lock.queue,
# named <priority>-<time in ns>-<pid>, and takes a slot only when its place in
# line is within the free slots (with one free slot only the first ticket
# goes, with two the first two), so the oldest ticket takes the next free
# slot. A hotfix (INITE_GATE_HOTFIX=1, `family.sh gate <PR> --hotfix`) has
# priority 0, every other run 1: it goes ahead of the normal runs waiting,
# never ahead of the ones running, and runs every check the same.
# A ticket whose pid is gone, or whose waiter stopped touching it, is dropped;
# a waiter that finds its own ticket gone writes it again under the same name,
# so its place is kept (a machine that slept makes every ticket look old).
# A slot whose holder's pid is gone is taken over.
#
# A run that holds a heavy slot exports INITE_GATE_LOCK_HELD, so a gate it
# starts inside does not wait for itself, for either lane; a run in a light
# slot exports INITE_GATE_LIGHT_HELD. CI runners are their own machines and
# skip both lanes.
#
#   . lock.sh; family_lock; ...; family_unlock         a heavy slot, as before
#   . lock.sh; family_lane heavy|light|none "what"     switch lanes between steps
#   trap family_release EXIT                           give back whatever is held
FAMILY_LOCK="${INITE_GATE_LOCK:-${XDG_CACHE_HOME:-$HOME/.cache}/inite/gate.lock}"
FAMILY_QUEUE="$FAMILY_LOCK.queue"
FAMILY_LIGHT="$FAMILY_LOCK.light"
FAMILY_HEAVY="$FAMILY_LOCK.heavy"
family_lock_taken=0
family_heavy_slot=""
family_ticket=""
family_light_slot=""

_family_alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }

# Nanoseconds where date has them (GNU, recent macOS), else perl's clock,
# else seconds and nine zeros: always 19 digits, so names sort by time.
_family_now() {
  _fl_now=$(date +%s%N 2>/dev/null || true)
  case "$_fl_now" in '' | *[!0-9]*) _fl_now=$(perl -MTime::HiRes=time -e 'printf "%.0f", time * 1e9' 2>/dev/null || true) ;; esac
  case "$_fl_now" in '' | *[!0-9]*) _fl_now="$(date +%s)000000000" ;; esac
  echo "$_fl_now"
}

# A directory lock (heavy, or a light slot) whose holder is gone: its pid is
# dead, or it has no pid a minute after it was made (died between mkdir and
# writing it).
_family_dead_holder() {
  [ -d "$1" ] || return 1
  _fl_p=$(cat "$1/pid" 2>/dev/null || true)
  if [ -n "$_fl_p" ]; then
    ! _family_alive "$_fl_p"
  else
    [ -n "$(find "$1" -prune -mmin +1 2>/dev/null)" ]
  fi
}

# Drop the tickets of waiters that are gone (pid dead) or stopped touching
# theirs for INITE_GATE_TICKET_STALE minutes (a pid reused by another process).
_family_sweep() {
  for _fl_t in "$FAMILY_QUEUE"/*; do
    [ -f "$_fl_t" ] || continue
    if ! _family_alive "${_fl_t##*-}" || [ -n "$(find "$_fl_t" -mmin +"${INITE_GATE_TICKET_STALE:-5}" 2>/dev/null)" ]; then
      rm -f "$_fl_t"
    fi
  done
}

# The heavy slots: slot 1 is gate.lock itself, the directory every older copy
# of this file takes with mkdir, so an old run and a new one share it and
# together never pass INITE_GATE_HEAVY_SLOTS; slots 2.. are gate.lock.heavy/<n>.
# A directory there past the number of slots (the setting was lowered) still
# counts while its holder lives.
# Free memory in GB, one decimal: macOS free+inactive+speculative pages times
# the page size, Linux MemAvailable. INITE_GATE_FREE_MEM_GB stands in for the
# reading (tests). Nothing printed when it cannot be read.
_family_free_gb() {
  if [ -n "${INITE_GATE_FREE_MEM_GB:-}" ]; then
    echo "$INITE_GATE_FREE_MEM_GB"
  elif [ -r /proc/meminfo ]; then
    awk '/^MemAvailable:/ { printf "%.1f\n", $2 / 1048576 }' /proc/meminfo
  elif command -v vm_stat >/dev/null 2>&1; then
    vm_stat 2>/dev/null | awk '
      /page size of/ { for (i = 1; i <= NF; i++) if ($i == "of") ps = $(i + 1) }
      /^Pages (free|inactive|speculative):/ { v = $NF; gsub(/\./, "", v); n += v }
      END { if (ps) printf "%.1f\n", n * ps / 1073741824 }'
  fi
}

family_lock() {
  [ -n "${CI:-}" ] && return 0
  [ -n "${INITE_GATE_LOCK_HELD:-}" ] && return 0
  _fl_slots="${INITE_GATE_HEAVY_SLOTS:-2}"
  case "$_fl_slots" in '' | *[!0-9]*) _fl_slots=2 ;; esac
  [ "$_fl_slots" -ge 1 ] || _fl_slots=1
  _fl_min="${INITE_GATE_HEAVY_MIN_FREE_GB:-40}"
  case "$_fl_min" in '' | *[!0-9.]*) _fl_min=40 ;; esac
  mkdir -p "$FAMILY_QUEUE" "$(dirname "$FAMILY_LOCK")"
  case "${INITE_GATE_HOTFIX:-}" in '' | 0) _fl_prio=1 ;; *) _fl_prio=0 ;; esac
  family_ticket="$_fl_prio-$(_family_now)-$$"
  _fl_what="${1:-gate} in $(pwd)"
  _fl_said=""
  while :; do
    [ -f "$FAMILY_QUEUE/$family_ticket" ] || printf '%s\n' "$_fl_what" >"$FAMILY_QUEUE/$family_ticket"
    touch "$FAMILY_QUEUE/$family_ticket"
    _family_sweep
    _fl_line=$(ls "$FAMILY_QUEUE" | LC_ALL=C sort)
    _fl_place=$(printf '%s\n' "$_fl_line" | grep -n -x -F "$family_ticket" | cut -d: -f1)
    _fl_of=$(printf '%s\n' "$_fl_line" | grep -c . || true)
    # Who holds a slot now; a slot whose holder is gone is taken over.
    _fl_busy=0
    _fl_who=""
    for _fl_d in "$FAMILY_LOCK" "$FAMILY_HEAVY"/*; do
      [ -d "$_fl_d" ] || continue
      if _family_dead_holder "$_fl_d"; then
        rm -rf "$_fl_d"
        continue
      fi
      _fl_busy=$((_fl_busy + 1))
      _fl_who="$_fl_who${_fl_who:+; }pid $(cat "$_fl_d/pid" 2>/dev/null || echo '?'): $(cat "$_fl_d/what" 2>/dev/null || echo '?')"
    done
    _fl_free=$((_fl_slots - _fl_busy))
    [ "$_fl_free" -ge 0 ] || _fl_free=0
    # A second heavy run only with the memory for it: under the floor, the
    # free slots count as taken while another heavy run goes.
    _fl_mem=""
    if [ "$_fl_busy" -ge 1 ] && [ "$_fl_free" -ge 1 ]; then
      _fl_gb=$(_family_free_gb)
      if [ -n "$_fl_gb" ] && awk -v a="$_fl_gb" -v b="$_fl_min" 'BEGIN { exit !(a < b) }'; then
        _fl_mem=$_fl_gb
        _fl_free=0
      fi
    fi
    # The oldest live tickets take the free slots: place p goes when p <= free.
    if [ -n "$_fl_place" ] && [ "$_fl_place" -le "$_fl_free" ]; then
      _fl_n=1
      while [ "$_fl_n" -le "$_fl_slots" ]; do
        if [ "$_fl_n" = 1 ]; then _fl_d="$FAMILY_LOCK"; else
          mkdir -p "$FAMILY_HEAVY"
          _fl_d="$FAMILY_HEAVY/$_fl_n"
        fi
        if mkdir "$_fl_d" 2>/dev/null; then
          echo $$ >"$_fl_d/pid"
          printf '%s\n' "$_fl_what" >"$_fl_d/what"
          family_heavy_slot="$_fl_d"
          break
        fi
        _fl_n=$((_fl_n + 1))
      done
      if [ -n "$family_heavy_slot" ]; then
        rm -f "$FAMILY_QUEUE/$family_ticket"
        family_ticket=""
        break
      fi
      # Another run took the slot between the count and the mkdir: count again.
      continue
    fi
    _fl_msg="place ${_fl_place:-?} of $_fl_of in line"
    [ "$_fl_prio" = 0 ] && _fl_msg="$_fl_msg, hotfix: ahead of the normal runs waiting, behind the running ones"
    if [ -n "$_fl_mem" ]; then
      _fl_msg="a heavy run is going ($_fl_who) and $_fl_mem GB of memory is free, under the $_fl_min GB a second one needs (INITE_GATE_HEAVY_MIN_FREE_GB); waiting as if its slot were taken, $_fl_msg"
      _fl_key="mem $_fl_who $_fl_place $_fl_of"
    elif [ "$_fl_busy" -ge "$_fl_slots" ]; then
      _fl_msg="every heavy slot is taken, $_fl_busy of $_fl_slots ($_fl_who); waiting for one, $_fl_msg"
      _fl_key="busy $_fl_who $_fl_place $_fl_of"
    else
      _fl_msg="waiting for the runs ahead in line ($_fl_free of $_fl_slots heavy slots free), $_fl_msg"
      _fl_key="line $_fl_free $_fl_place $_fl_of"
    fi
    if [ "$_fl_key" != "$_fl_said" ]; then
      echo "gate: $_fl_msg." >&2
      _fl_said="$_fl_key"
    fi
    sleep "${INITE_GATE_LOCK_POLL:-3}"
  done
  family_lock_taken=1
  INITE_GATE_LOCK_HELD=$$
  export INITE_GATE_LOCK_HELD
}

family_unlock() {
  [ "$family_lock_taken" = 1 ] || return 0
  [ -n "$family_heavy_slot" ] && [ "$(cat "$family_heavy_slot/pid" 2>/dev/null)" = "$$" ] && rm -rf "$family_heavy_slot"
  family_heavy_slot=""
  family_lock_taken=0
  unset INITE_GATE_LOCK_HELD
  return 0
}

family_light() {
  [ -n "${CI:-}" ] && return 0
  [ -n "${INITE_GATE_LOCK_HELD:-}" ] && return 0
  [ -n "${INITE_GATE_LIGHT_HELD:-}" ] && return 0
  _fl_slots="${INITE_GATE_LIGHT_SLOTS:-2}"
  case "$_fl_slots" in '' | *[!0-9]*) _fl_slots=2 ;; esac
  [ "$_fl_slots" -ge 1 ] || _fl_slots=1
  mkdir -p "$FAMILY_LIGHT"
  _fl_said=""
  while :; do
    _fl_i=1
    while [ "$_fl_i" -le "$_fl_slots" ]; do
      _fl_d="$FAMILY_LIGHT/$_fl_i"
      if mkdir "$_fl_d" 2>/dev/null; then
        echo $$ >"$_fl_d/pid"
        printf '%s\n' "${1:-light step} in $(pwd)" >"$_fl_d/what"
        family_light_slot="$_fl_d"
        INITE_GATE_LIGHT_HELD=$$
        export INITE_GATE_LIGHT_HELD
        return 0
      fi
      if _family_dead_holder "$_fl_d"; then
        rm -rf "$_fl_d"
        continue
      fi
      _fl_i=$((_fl_i + 1))
    done
    if [ -z "$_fl_said" ]; then
      echo "gate: the $_fl_slots light slots are busy ($(cat "$FAMILY_LIGHT"/*/what 2>/dev/null | tr '\n' ';' | sed 's/;$//')); waiting for one." >&2
      _fl_said=1
    fi
    sleep "${INITE_GATE_LIGHT_POLL:-1}"
  done
}

family_light_release() {
  [ -n "$family_light_slot" ] || return 0
  [ "$(cat "$family_light_slot/pid" 2>/dev/null)" = "$$" ] && rm -rf "$family_light_slot"
  family_light_slot=""
  unset INITE_GATE_LIGHT_HELD
  return 0
}

# The lane for the next step. Never holds both: the heavy lock is never waited
# for while a light slot is held, so no two runs wait for each other.
# Consecutive heavy steps keep the lock (the holder's "what" names the step).
family_lane() {
  case "$1" in
    heavy)
      family_light_release
      if [ "$family_lock_taken" = 1 ]; then
        printf '%s\n' "${2:-gate} in $(pwd)" >"$family_heavy_slot/what"
      else
        family_lock "$2"
      fi
      ;;
    light)
      family_unlock
      [ -n "$family_light_slot" ] || family_light "$2"
      ;;
    none)
      family_unlock
      family_light_release
      ;;
    *)
      echo "family_lane: heavy, light or none, not '$1'" >&2
      return 2
      ;;
  esac
}

# Whatever this run holds or waits for, given back (the EXIT trap).
family_release() {
  family_unlock
  family_light_release
  if [ -n "$family_ticket" ]; then rm -f "$FAMILY_QUEUE/$family_ticket"; fi
  family_ticket=""
  return 0
}
