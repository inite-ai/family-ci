# The gate runs on the Node the deploy runs: the major the repo's .nvmrc
# names (the `node-version` rule holds the Dockerfile and the deploy
# workflows to the same major). Sourced by gate.sh and pr-gate.sh.
#
# WHY. 22.11.2026: the family gate ran on the machine's Node 24 while
# inite.food's deploy ran its tests on Node 22 (.nvmrc, Dockerfile and
# deploy.yml all said 22). A test passed the gate and failed the deploy.
# The gate now takes the deploy's Node, or stops: a gate on another Node is
# not a green gate.
#
#   . node.sh; family_node        (in the repo's checkout)
#
# Where it looks, for the newest installed v<major>.x:
#   $INITE_NODE_DIRS (colon-separated directories that hold v<x.y.z>/bin),
#   $NVM_DIR/versions/node (nvm; ~/.nvm by default),
#   Homebrew's node@<major> (/opt/homebrew/opt, /usr/local/opt).
# CI is skipped: the workflow's setup-node reads the same .nvmrc.

# The major in a .nvmrc ("22", "v22.11.0", "lts/jod" is not a major: none).
family_node_want() {
  [ -f .nvmrc ] || return 0
  sed -n '1s/^[[:space:]]*v\{0,1\}\([0-9][0-9]*\).*/\1/p' .nvmrc
}

# The bin directory of the newest installed Node of major $1, or nothing.
family_node_find() {
  want="$1"
  dirs="${INITE_NODE_DIRS:-${NVM_DIR:-$HOME/.nvm}/versions/node}"
  best=""
  best_key=""
  old_ifs="$IFS"
  IFS=:
  for d in $dirs; do
    IFS="$old_ifs"
    for v in "$d"/v"$want".*; do
      [ -x "$v/bin/node" ] || continue
      ver=${v##*/v}
      # Sortable key: each part zero-padded to 5 digits.
      key=$(printf '%s' "$ver" | awk -F. '{ printf "%05d%05d%05d", $1, $2, $3 }')
      if [ -z "$best_key" ] || [ "$key" \> "$best_key" ]; then best="$v/bin"; best_key="$key"; fi
    done
    IFS=:
  done
  IFS="$old_ifs"
  if [ -z "$best" ] && [ -z "${INITE_NODE_DIRS:-}" ]; then
    for b in /opt/homebrew/opt/node@"$want"/bin /usr/local/opt/node@"$want"/bin; do
      [ -x "$b/node" ] && { best="$b"; break; }
    done
  fi
  printf '%s' "$best"
}

family_node() {
  [ -n "${CI:-}" ] && return 0
  want=$(family_node_want)
  [ -n "$want" ] || return 0
  have=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo "")
  if [ "$have" = "$want" ]; then
    echo "── node: $(node -v) (.nvmrc $want)"
    return 0
  fi
  bin=$(family_node_find "$want")
  if [ -z "$bin" ]; then
    echo "✗ gate: the deploy runs Node $want (.nvmrc) and this machine has none (it runs ${have:-no node}); install it (nvm install $want), then run the gate again. A gate on another Node is not a green gate." >&2
    return 1
  fi
  PATH="$bin:$PATH"
  export PATH
  echo "── node: $(node -v) from $bin (.nvmrc $want; the machine's default is ${have:-none})"
}
