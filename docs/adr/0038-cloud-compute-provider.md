# ADR 0038: Compute for each Dash Cloud instance

## Status

Proposed. This ADR does not approve a price. This ADR does not approve new spend.
Cooper must approve each item that needs new spend.

Date of the official document check: December 28, 2026.

## Later decision

On December 27, 2026, Cooper decided that Dash Cloud uses Cloudflare only.
The Cloud Run parts of this ADR are superseded.
See [ADR 0043](0043-cloud-instance-provisioning.md).
Customers cannot get a fixed outbound IP for allowlists unless a later check confirms a Cloudflare option.

## Context

The architecture plan uses Cloudflare Containers as the first compute provider.
The plan keeps Cloud Run as a fallback behind a provider interface.

This repository already runs Dash in a Cloudflare container.
`wrangler.jsonc` deploys the Worker `dash-development` to `demo.dash.io`.
The container class is `DashContainer`.
The image is `./Dockerfile`.
`max_instances` is 1.
`instance_type` is `basic`.
`rollout_step_percentage` is 100.
The Worker sends each request to the instance with the name `dev`.
`packages/container-worker/src/index.ts` sets `sleepAfter` to `"1h"`.
The class extends `Container` from `@cloudflare/containers` 0.3.7.

`wrangler.site.jsonc` uses the same pattern for the website on `dev.dash.io`.
See [ADR 0006](0006-dev-workers-container.md) and [ADR 0013](0013-demo-host-and-dev-website.md).

[ADR 0019](0019-dash-cloud-plans-and-prices.md) says that each Cloud organization has one container.
That ADR names the instance types `basic` and `standard-1`.
Dash Cloud does not provision a workspace yet.

The earlier discussion said that image and size selection for each instance was beta.
This spike checks that claim against the current official documents.

## Options

1. Keep the current `default` schedule policy.
   One container application uses one image and one instance type.
   Named Durable Objects can still give each instance a stable name.
   A size change needs a second container application, or a rollout of the whole application.
2. Move to the `durable_object` schedule policy.
   Durable Object code selects the image and the instance size at start.
   The official documents mark this policy as public beta.
3. Use Cloud Run as the first compute provider.
4. Keep Cloudflare as the first provider.
   Put Cloud Run behind a provider interface.

## Decision

Proposed:

- Use Cloudflare Containers as the first compute provider for Dash Cloud.
- Keep Cloud Run as the fallback behind a provider interface.
- Give each Dash instance one named container identity.
- Do not treat a container snapshot as a database backup.
  App state stays in MongoDB.
  See [ADR 0007](0007-mongodb-app-state.md).

Needs Cooper's approval:

- Use of the `durable_object` schedule policy in production while that policy is public beta.
- A new Cloud Run project, a new Google Cloud account, or any Cloud Run spend.
- Any new Cloudflare spend above the current demo and website deploys.

Until Cooper decides the beta item, Phase 1 can keep one image and one size for each container application.
The provider interface must still allow a later size and image for each instance.

## Findings

### Product status

Cloudflare Containers are generally available.
The changelog date is April 13, 2026.
Containers need the Workers Paid plan.

The `durable_object` schedule policy is public beta.
The changelog date is September 30, 2026.
The schedule policy page still marks that policy as beta on December 28, 2026.

The `default` schedule policy is deprecated.
A config file that omits `scheduling_policy` selects `default`.
The current `wrangler.jsonc` omits `scheduling_policy`.
Thus the demo deploy uses the deprecated `default` policy.

The schedule policy of an existing container application cannot change.
A move to `durable_object` needs a new container application and a new Durable Object class.

The `@cloudflare/containers` package is deprecated.
Cloudflare wrote that it will maintain the `Container` class through December 31, 2026.
Deploys that already exist continue after that date.
The class will not get updates after that date.
The replacement is `ctx.container` on a Durable Object.
The `Container` class does not support the `durable_object` policy.
A move to that policy needs the Durable Object Container API.

### Image and size for each instance

On the `default` policy, Wrangler sets one image and one `instance_type` for the application.
The current demo uses this model.

On the `durable_object` policy, `ctx.container.start()` accepts `image` and `instance`.
Named sizes are `lite`, `basic`, `standard-1`, `standard-2`, `standard-3`, and `standard-4`.
If code omits `instance`, the size is `lite`.
A custom size is also possible, within account limits.

A named image on the `durable_object` policy must be a Dockerfile or a digest in the Cloudflare registry.
A direct Docker Hub, Amazon ECR, or Google Artifact Registry reference is not valid on that policy.

This finding changes the plan.
Per-instance image and size selection is still beta.
It is not a GA feature.

### Quotas and limits

The official limits page lists these default account limits:

| Resource | Default limit |
| --- | --- |
| vCPU for each instance | 8 |
| Memory for each instance | 24 GiB |
| Disk for each instance | 40 GB |
| Concurrent memory | 60 TiB |
| Concurrent vCPU | 15,000 |
| Concurrent disk | 300 TB |
| Image size | Same as instance disk |
| Image storage for each account | 50 GB |

Cloudflare wrote on December 17, 2026 that the per-instance defaults doubled.
The limits page says that these values are defaults and can increase.

The predefined sizes are:

| Instance type | vCPU | Memory | Disk |
| --- | --- | --- | --- |
| `lite` | 1/16 | 256 MiB | 2 GB |
| `basic` | 1/4 | 1 GiB | 4 GB |
| `standard-1` | 1/2 | 4 GiB | 8 GB |
| `standard-2` | 1 | 6 GiB | 12 GB |
| `standard-3` | 2 | 8 GiB | 16 GB |
| `standard-4` | 4 | 12 GiB | 20 GB |

The `durable_object` policy does not support `max_instances`.
Application code must enforce a cap.
Running instances count toward the account limits.

This spike did not read the live Cloudflare account limits.
The live quota of the Dash account is unknown.

### Regional placement

On the `durable_object` policy, Cloudflare selects a location at `start()`.
The Durable Object jurisdiction limits the eligible locations.
That policy does not support application-level region lists.

On the `default` policy, config can set `regions` and `jurisdiction`.
The current Wrangler files set no placement constraint.

A container and its Durable Object are not always in the same location.
After a stop, the next start can use a different location.

### Rollout behavior

On the `default` policy, a deploy can start a rollout.
The Worker becomes active before the image rollout finishes.
A deploy success means that the rollout started.
It does not mean that each instance already runs the new image.

The current Wrangler files set `rollout_step_percentage` to 100.
`max_instances` is 1, so a rollout replaces that one instance.

On the `durable_object` policy, instances do not join an application rollout.
Application code stops an instance and starts it with the selected image.

A rollout or a sleep starts the container from a fresh disk.
See [ADR 0007](0007-mongodb-app-state.md).

### Sleep and wake

The Containers price page says that charges start when a request reaches the container.
Charges stop after the instance sleeps.

The current code uses `sleepAfter = "1h"`.
[ADR 0019](0019-dash-cloud-plans-and-prices.md) says that Free and Pro sleep after 15 minutes.
The demo sleep is one hour.
The two values do not match.
A later Cloud change must set the sleep from the plan.

On the Durable Object Container API, `setInactivityTimeout()` sets the idle time.
The value must be more than 0 and at most 6 hours.
A Business plan that never sleeps cannot use this timeout as "never".
The runtime can still stop a container for a host event.
Cloudflare does not promise a fixed maximum runtime.

A request to a named instance that is asleep starts that instance again.
The disk is empty after sleep.

### Price model

This ADR records published list prices.
These prices are not Dash prices.
These prices are not approved.

Containers need the Workers Paid plan.
That plan has a minimum charge of $5 each month.

Published container rates on December 28, 2026:

- Memory: $0.0000025 for each GiB-second after 25 GiB-hours.
- CPU: $0.000020 for each vCPU-second after 375 vCPU-minutes.
- Disk: $0.00000007 for each GB-second after 200 GB-hours.
- Memory and disk follow the instance type.
- CPU follows active use.

Each container also has a Durable Object.
Workers and Durable Objects have separate prices.

[ADR 0042](0042-cloud-cold-start-and-cost.md) records cost estimates.
Those estimates are not measurements.

### Cloud Run fallback

Cloud Run can run the same Dash image.
Cloud Run scales instances from request load.
Cloud Run can keep a minimum instance count.

Cloud Run is not in this repository.
A Cloud Run fallback needs a Google Cloud project.
That project is new spend.
Cooper must approve that spend before any Cloud Run work.

The provider interface must hide start, stop, health, size, image, and wake.
Phase 1 can implement the Cloudflare provider first.
The interface must not assume Cloudflare names in the registry contract.

## Consequences

- Phase 1 must not assume that one Wrangler container entry can set a different image or size for each Dash instance.
- A production design that needs a size or image for each instance has two paths.
  Wait for GA of the `durable_object` policy.
  Or get Cooper's approval to use the beta policy.
- The current demo uses a deprecated schedule policy and a deprecated `Container` class.
  A later change must plan that migration.
  This spike does not change runtime code.
- Sleep for Cloud instances must follow the plan in ADR 0019 after provision exists.
  The demo can keep its current sleep until that change.
- Native horizontal scale of one Dash instance is not a Cloudflare Containers feature today.
  The Containers FAQ says that built-in autoscale is not available today.
  One named instance is the current Dash model.
- Cloud Run remains the fallback when private network, static egress, or native horizontal scale become decisive.
  See [ADR 0039](0039-cloud-outbound-networking.md).

## Sources

Checked on December 28, 2026.

- https://developers.cloudflare.com/containers/
- https://developers.cloudflare.com/changelog/post/2026-04-13-containers-sandbox-ga/
- https://developers.cloudflare.com/changelog/post/2026-09-30-durable-object-scheduling-policy/
- https://developers.cloudflare.com/containers/configuration/scheduling-policy/
- https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-scheduling-policy/
- https://developers.cloudflare.com/containers/guides/migrate-to-durable-object-container-api/
- https://developers.cloudflare.com/containers/platform/limits/
- https://developers.cloudflare.com/changelog/post/2026-12-17-double-default-instance-limits/
- https://developers.cloudflare.com/containers/concepts/placement/
- https://developers.cloudflare.com/containers/configuration/rollouts/
- https://developers.cloudflare.com/containers/concepts/architecture/
- https://developers.cloudflare.com/containers/faq/
- https://developers.cloudflare.com/containers/api/durable-object-container/
- https://developers.cloudflare.com/containers/platform/pricing/
- https://blog.cloudflare.com/faster-agent-sandboxes/
- https://cloud.google.com/run/docs
- https://docs.cloud.google.com/run/docs/about-instance-autoscaling
- https://docs.cloud.google.com/run/docs/configuring/min-instances
