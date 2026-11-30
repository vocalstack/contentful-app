#!/usr/bin/env bash
# One command: build the app and its function, start the fake Contentful, run the
# browser test, stop the servers.
#
#   e2e/run.sh                              against a fake VocalStack (e2e/fake-vocalstack.mjs)
#   VOCALSTACK_API_KEY=vs_key_… e2e/run.sh  against a real VocalStack
#
# Optional: VOCALSTACK_API_URL (with a key; default http://127.0.0.1:8090), E2E_AUDIO (an
# mp3 of speech; default e2e/fixtures/episode-042.mp3, and without a key a second of
# silence made here), E2E_CHROMIUM, E2E_SHOTS, E2E_SKIP_BUILD=1, E2E_HOST_PORT /
# E2E_APP_PORT / E2E_ASSET_PORT (5180-5182), E2E_VOCALSTACK_PORT (the fake's, 5183).
set -euo pipefail
cd "$(dirname "$0")/.."

export E2E_HOST_PORT="${E2E_HOST_PORT:-5180}" E2E_APP_PORT="${E2E_APP_PORT:-5181}" E2E_ASSET_PORT="${E2E_ASSET_PORT:-5182}"
ports=("$E2E_HOST_PORT" "$E2E_APP_PORT" "$E2E_ASSET_PORT")
mkdir -p e2e/results

fake=
if [ -z "${VOCALSTACK_API_KEY:-}" ]; then
  fake=1
  export E2E_VOCALSTACK_PORT="${E2E_VOCALSTACK_PORT:-5183}"
  export VOCALSTACK_API_KEY=vs_key_e2e_fake_not_a_real_key E2E_FAKE_KEY=vs_key_e2e_fake_not_a_real_key
  export VOCALSTACK_API_URL="http://127.0.0.1:$E2E_VOCALSTACK_PORT"
  ports+=("$E2E_VOCALSTACK_PORT")
  if [ -z "${E2E_AUDIO:-}" ]; then
    export E2E_AUDIO="$PWD/e2e/results/silence.mp3"
    node e2e/fake-vocalstack.mjs --silence "$E2E_AUDIO"
  fi
  echo "No VOCALSTACK_API_KEY: using the fake VocalStack on $VOCALSTACK_API_URL"
fi
export VOCALSTACK_API_URL="${VOCALSTACK_API_URL:-http://127.0.0.1:8090}"
export E2E_AUDIO="${E2E_AUDIO:-$PWD/e2e/fixtures/episode-042.mp3}"
[ -f "$E2E_AUDIO" ] || { echo "No audio at $E2E_AUDIO: set E2E_AUDIO to a short mp3 of speech" >&2; exit 2; }

listening() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
for p in "${ports[@]}"; do
  if listening "$p"; then echo "Port $p is in use" >&2; exit 2; fi
done

[ "${E2E_SKIP_BUILD:-}" = 1 ] || npm run build >/dev/null

pids=()
stop_servers() {
  [ ${#pids[@]} -eq 0 ] || kill "${pids[@]}" 2>/dev/null || true
}
trap stop_servers EXIT
wait_for() {
  for _ in $(seq 100); do
    if ! kill -0 "$1" 2>/dev/null; then echo "$3 did not start:" >&2; cat "$4" >&2; exit 2; fi
    if listening "$2"; then return 0; fi
    sleep 0.1
  done
  echo "$3 did not answer on port $2" >&2
  exit 2
}

if [ -n "$fake" ]; then
  node e2e/fake-vocalstack.mjs >e2e/results/fake-vocalstack.log 2>&1 &
  pids+=($!)
  wait_for $! "$E2E_VOCALSTACK_PORT" "The fake VocalStack" e2e/results/fake-vocalstack.log
fi
node e2e/server.mjs >e2e/results/server.log 2>&1 &
pids+=($!)
wait_for $! "$E2E_HOST_PORT" "The fake Contentful" e2e/results/server.log

node e2e/contentful.spec.mjs
