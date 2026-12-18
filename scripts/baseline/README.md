# Local baseline

This script measures Dash on one process with a CPU limit and a memory limit. It uses local database containers and synthetic rows. It does not call a hosted Dash environment.

## Limits

The production container in `wrangler.jsonc` uses `instance_type` `basic`. That instance has 1/4 vCPU, 1 GiB of memory, and 4 GB of disk. `run.sh` starts Docker with `--cpus=0.25` and `--memory=1g`.

## Run

1. Start local Postgres, MySQL, and MongoDB. Use the test compose file. Publish them on the loopback ports.
2. Run `bash scripts/baseline/run.sh`.
3. Read the JSON file that the script writes. The default path is `/tmp/dash-baseline/result.json`.

The script rejects a database host that is not `localhost`, `127.0.0.1`, or `::1`.

Set `BASELINE_RUNS` to change the run count. The default is 3. Set `BASELINE_SAMPLES` to change the sample count for the short routes. The default is 20.

The large merge loads 99000 rows. A source that fills the 100000 row cap fails.

The script holds no secret. It reads the local test passwords from the environment. The defaults match the test compose file.
