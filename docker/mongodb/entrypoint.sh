#!/bin/sh
# The official image starts a temporary server for the init scripts.
# It then starts the real server. The port can still be in use.
# Exit 48 means that. Retry that exit. Keep every other exit code.

child=0

stop_child() {
  if [ "$child" -ne 0 ]; then
    kill -TERM "$child" 2>/dev/null || true
    wait "$child" 2>/dev/null || true
  fi
  exit 143
}

trap stop_child TERM INT

attempt=0
while [ "$attempt" -lt 5 ]; do
  docker-entrypoint.sh "$@" &
  child=$!
  wait "$child"
  code=$?
  child=0
  if [ "$code" -ne 48 ]; then
    exit "$code"
  fi
  attempt=$((attempt + 1))
  sleep 2
done

exit 48
