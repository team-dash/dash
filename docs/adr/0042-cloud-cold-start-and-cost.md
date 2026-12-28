# ADR 0042: Cold start and cost estimates for each Cloud instance

## Status

Proposed. This ADR does not approve a price. This ADR does not approve new spend.
Each number in this ADR is an estimate or a published list price.
No number in this ADR is a Dash measurement.

Date of the official document check: December 28, 2026.

## Later decision

On December 27, 2026, Cooper decided that Dash Cloud uses Cloudflare only.
The Cloud Run parts of this ADR are superseded.
See [ADR 0043](0043-cloud-instance-provisioning.md).

## Context

The architecture plan says that earlier 1–3 second cold-start figures were provider estimates.
The plan asks for estimates of cold start, memory, concurrent requests, large merges, database connections, and cost for each instance.

[ADR 0019](0019-dash-cloud-plans-and-prices.md) already records a cost basis from November 13, 2026.
The website plans in that ADR are accepted product prices.
Those product prices are not the subject of this spike.
This spike does not change ADR 0019.

The demo container uses instance type `basic` and sleeps after one hour.
Cloud provision does not exist yet.
This spike did not start a Cloud instance and did not read a bill.

## Options

1. Treat the Cloudflare 1–3 second note as the Dash cold-start result.
2. Measure Dash on the current demo host, with no new service.
3. Create a new paid environment only for measurement.
4. Record estimates now, and measure later with no new spend.

## Decision

Proposed:

- Label every cold-start and cost figure as an estimate until a measurement exists.
- Do not use the Cloudflare 1–3 second note as a Dash result.
- Use the measurement plan in this ADR.
  That plan needs no new account and no new spend.
- Recalculate cost if a published list price changes.
- Do not change the website plan prices in this spike.

Needs Cooper's approval:

- Any measurement that creates a new Cloudflare application, a new Cloud Run service, or a new Atlas cluster.
- Any change to the accepted plan prices in ADR 0019.

## Estimates

### Cold start

Cloudflare says that a container cold start can often be in the 1–3 second range.
Cloudflare also says that image size and start code change that time.

A September 30, 2026 Cloudflare blog post reports a median start of 648 milliseconds on the new schedule path.
That figure is a provider benchmark.
It is not a Dash measurement.
The current Dash deploy does not use that schedule path.

Cloud Run does not publish a 1–3 second Dash start time.
Cloud Run says that an instance must listen within 4 minutes.
A request can wait for a new instance.

Dash start also includes Node process start, MongoDB connect, and index checks.
`packages/web/src/server/db.ts` sets `serverSelectionTimeoutMS` to 5,000.
A failed database connect can take longer than the container start.

Estimate for a Dash cold start on the current `basic` image: unknown.
The provider note of 1–3 seconds is a lower-bound hint only.
It is not a Dash result.

### Memory and size

The current image runs on `basic`: 1/4 vCPU, 1 GiB memory, 4 GB disk.
[ADR 0019](0019-dash-cloud-plans-and-prices.md) assigns `basic` to Free and Pro, and `standard-1` to Business.

DuckDB merge can use a 256 MB memory limit and a 1 GB spill limit.
See [ADR 0028](0028-duckdb-merge-engine.md).
A large merge on `basic` can exhaust 1 GiB.
This spike did not measure that case.

Estimate: `basic` can be too small for a heavy merge.
A separate job container is still a plan item.
This ADR does not approve that container.

### Concurrent requests

The demo sets `max_instances` to 1.
One container serves each request for `demo.dash.io`.

Cloudflare Containers do not autoscale a named instance today.
Concurrent requests share that one process.

This spike did not measure concurrent Dash requests.

### Database connections

See [ADR 0040](0040-cloud-control-plane.md).

Estimate: one awake instance can open up to 100 MongoDB pool connections.
The driver default is 100.
Dash does not set a lower value on the app-state client.
The Atlas example uses 1,500 connections for each M10 node.
About 15 awake instances at a full pool can reach that node limit.
This estimate ignores monitor sockets and Atlas reserved connections.

### Cost for each awake hour

Published Cloudflare list prices on December 28, 2026 match the rates in ADR 0019:

- Memory: $0.0000025 for each GiB-second
- CPU: $0.000020 for each vCPU-second of active use
- Disk: $0.00000007 for each GB-second
- Durable Object duration: $12.50 for each million GB-seconds, at 128 MB

The arithmetic below uses those list prices.
It ignores monthly included amounts.
It is an estimate of list-price usage, not a bill.

`basic` (1/4 vCPU, 1 GiB, 4 GB), one awake hour:

| Part | 25% CPU | 100% CPU |
| --- | --- | --- |
| Memory | $0.0090 | $0.0090 |
| Disk | $0.0010 | $0.0010 |
| CPU | $0.0045 | $0.0180 |
| Durable Object | $0.0058 | $0.0058 |
| Sum before extra request cost | $0.0203 | $0.0338 |

`standard-1` (1/2 vCPU, 4 GiB, 8 GB), one awake hour:

| Part | 25% CPU | 100% CPU |
| --- | --- | --- |
| Memory | $0.0360 | $0.0360 |
| Disk | $0.0020 | $0.0020 |
| CPU | $0.0090 | $0.0360 |
| Durable Object | $0.0058 | $0.0058 |
| Sum before extra request cost | $0.0528 | $0.0798 |

ADR 0019 adds 10% for requests, logs, and egress.
This ADR does not repeat that margin rule.
This ADR does not set a customer price.

An idle container that stays awake still incurs memory, disk, and Durable Object time.
CPU follows active use.

Cloud Run list prices depend on region and billing mode.
This ADR does not convert those prices into a Dash instance cost.
A Cloud Run estimate needs a region choice from Cooper.

### Sleep, agents, and hours

[ADR 0019](0019-dash-cloud-plans-and-prices.md) says that an MCP agent can keep the server awake.
A poll interval shorter than the sleep time uses each hour of the month.

The demo sleep is one hour.
The accepted Cloud plan sleep is 15 minutes for Free and Pro.

A cost estimate for a month must count awake hours, not request count alone.

## Measurement plan with no spend

Do these steps only on resources that already exist.
Do not create a new paid service.
Do not change production config in this spike.

1. Record the current demo image digest, instance type, and `sleepAfter` value from the repository.
2. On a local machine, build the same Dockerfile.
3. Start the container with local MongoDB.
4. Measure time from process start to the first successful health or login response.
5. Repeat the local start at least 10 times.
6. Record memory of the Node process after start, after a dashboard read, and after a merge.
7. Read existing Cloudflare logs for `demo.dash.io` if the operator already has dashboard access.
   Record `container started` and the next successful request time.
   Do not add a new log product.
8. From the same existing container, open a MongoDB connection and record success or failure.
   Do not add a new Atlas cluster for this check.
9. Count current Atlas connections if the operator already has Atlas access.
10. Write each result as a measurement, with the date and the host.
    Keep estimates and measurements in separate tables.

Do not deploy a second Worker for this plan.
Do not enable R2, Cloud Run, or a new hostname for this plan.

If the operator has no dashboard access in the measurement session, stop at the local steps.
Mark the Cloudflare cold-start result as unknown.

## Consequences

- Phase 1 must not quote 1–3 seconds as a Dash SLA.
- A later measurement can replace the unknown Dash cold-start value.
- Pool size and instance count need a connection budget before many instances share one Atlas cluster.
- Cost estimates in this ADR can change when Cloudflare changes a list price.
- Website prices stay as ADR 0019 records them.
- This spike does not measure production traffic.

## Sources

Checked on December 28, 2026.

- https://developers.cloudflare.com/containers/faq/
- https://developers.cloudflare.com/containers/concepts/architecture/
- https://developers.cloudflare.com/containers/platform/pricing/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://blog.cloudflare.com/faster-agent-sandboxes/
- https://cloud.google.com/run/pricing
- https://docs.cloud.google.com/run/docs/container-contract
- https://docs.cloud.google.com/run/docs/about-instance-autoscaling
- https://www.mongodb.com/docs/atlas/reference/atlas-limits/
- https://www.mongodb.com/docs/drivers/node/current/connect/connection-options/connection-pools/
- https://www.mongodb.com/docs/atlas/reference/atlas-limits/
