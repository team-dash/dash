#!/usr/bin/env bash
# Run the baseline inside a 0.25 CPU and 1 GiB memory limit.
# The script does not call a hosted environment.

set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
out=${BASELINE_OUT_DIR:-/tmp/dash-baseline}
image=${BASELINE_IMAGE:-dash-baseline:local}

if [[ "${out}" == *"demo.dash.io"* ]]; then
  echo "The output path is not local." >&2
  exit 2
fi

mkdir -p "${out}/spill"

docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then
  if sudo -n docker info >/dev/null 2>&1; then
    docker_cmd=(sudo docker)
  else
    echo "Docker is not available. Start Docker, then run this script again." >&2
    exit 2
  fi
fi

"${docker_cmd[@]}" build -t "${image}" -f "${root}/scripts/baseline/Dockerfile" "${root}/scripts/baseline"

"${docker_cmd[@]}" run --rm \
  --cpus=0.25 \
  --memory=1g \
  --memory-swap=1g \
  --network host \
  -v "${root}:/work:ro" \
  -v "${out}:/out" \
  -e BASELINE_OUT=/out/result.json \
  -e TMPDIR=/out/spill \
  -e BASELINE_LIMIT_MODE=docker \
  -e BASELINE_CPU=0.25 \
  -e BASELINE_MEMORY=1g \
  -e BASELINE_RUNS="${BASELINE_RUNS:-3}" \
  -e BASELINE_SAMPLES="${BASELINE_SAMPLES:-20}" \
  -e DASH_TEST_MONGODB_HOST="${DASH_TEST_MONGODB_HOST:-127.0.0.1}" \
  -e DASH_TEST_MONGODB_PORT="${DASH_TEST_MONGODB_PORT:-27029}" \
  -e DASH_TEST_MONGODB_USER="${DASH_TEST_MONGODB_USER:-dash}" \
  -e DASH_TEST_MONGODB_PASSWORD="${DASH_TEST_MONGODB_PASSWORD:-dash}" \
  -e DASH_TEST_MONGODB_AUTH_SOURCE="${DASH_TEST_MONGODB_AUTH_SOURCE:-admin}" \
  -e DASH_TEST_POSTGRES_HOST="${DASH_TEST_POSTGRES_HOST:-127.0.0.1}" \
  -e DASH_TEST_POSTGRES_PORT="${DASH_TEST_POSTGRES_PORT:-54329}" \
  -e DASH_TEST_POSTGRES_USER="${DASH_TEST_POSTGRES_USER:-dash}" \
  -e DASH_TEST_POSTGRES_PASSWORD="${DASH_TEST_POSTGRES_PASSWORD:-dash}" \
  -e DASH_TEST_POSTGRES_DATABASE="${DASH_TEST_POSTGRES_DATABASE:-dash}" \
  -e DASH_TEST_MYSQL_HOST="${DASH_TEST_MYSQL_HOST:-127.0.0.1}" \
  -e DASH_TEST_MYSQL_PORT="${DASH_TEST_MYSQL_PORT:-33029}" \
  -e DASH_TEST_MYSQL_USER="${DASH_TEST_MYSQL_USER:-dash}" \
  -e DASH_TEST_MYSQL_PASSWORD="${DASH_TEST_MYSQL_PASSWORD:-dash}" \
  -e DASH_TEST_MYSQL_DATABASE="${DASH_TEST_MYSQL_DATABASE:-dash}" \
  -e HOME=/tmp \
  "${image}" \
  node --experimental-transform-types --import /work/scripts/baseline/register.mjs /work/scripts/baseline/workload.ts

echo "Baseline JSON: ${out}/result.json"
