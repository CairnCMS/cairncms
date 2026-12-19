# Integration harness reference

Use this reference when extending fixtures, diagnosing interrupted runs, or changing the harness. Start with the
[README](README.md) for everyday test commands and a first-suite example.

## Selection and failure reporting

File arguments are Vitest path filters relative to `tests/integration`. Multiple filters select their union. `-t`
matches a regular expression against full test names. Unmatched files, invalid expressions, and empty selections fail
before services start.

A local selection containing only declared vendor exclusions reports `NOT APPLICABLE`, with reasons and zero runnable
cases. It exits successfully without claiming any case passed. CI requires an explicit vendor and at least one runnable
case. It rejects file/name filters and listing-only execution.

Local runs stop on failure unless `--collect-all` is set. CI always collects all failures. Retries are disabled.
`.only`, undeclared skips, per-case retries, repeats, concurrent test bodies, and inverted failures are rejected.

Local runs default to one worker. `--workers` accepts 1 through 4. Ordinary files can run in parallel with separate
databases and API processes. Files named `*.load.test.ts` run first, one at a time, before any ordinary file starts.
Separate invocations can still compete for machine resources.

Failures appear in piped output during execution. Vitest reports completed cases after their hooks finish, so a running
hook remains subject to its deadline. Actions also receives native Vitest error annotations.

The final summary distinguishes failures, blocked dependents, unexpected skips, and selected cases that never ran. A
failed shared prerequisite is reported by its first dependent case. Remaining dependents are blocked without repeating
setup. Missing, malformed, or incomplete reports fail the command even if the runner exits successfully. Pending cases
after cancellation or an early stop are not counted as passes.

## Extend fixtures

### Setup and case independence

Every suite calls `initializeFixtures()` after imports and any `vi.setConfig()` call. This registers a native hook so
automatic fixture setup uses the hook deadline. Missing initialization or a later hook-timeout change fails collection.
Resolve expensive prerequisites through an automatic fixture or native hook. Lazy fixtures requested by a test body use
the body deadline.

Cases must establish their prerequisites without depending on another case. Module imports declare tests before
provisioning, so do not create resources at import time. File isolation does not reset state between cases. Use fixtures
or hooks to reset shared data where needed, and do not run bodies concurrently against mutable file fixtures.

Use `setupRequest` and `setupGraphQL` from [fixtures/request.ts](fixtures/request.ts) for setup requests. They check
successful responses and returned data, with API error details on failure. Use the ordinary request helper for
intentional rejection tests, or specify the expected rejection with `.expect(status)`.

### Field metadata

`CreateField` from [fixtures/schema.ts](fixtures/schema.ts) does not add the app's type-specific `meta.special` values.
When modeling fields created through the app, supply the values defined by
[getSpecialForType](../../app/src/utils/get-special-for-type.ts). These flags affect value processing, including JSON
parsing and boolean conversion.

For example, create a JSON field on an existing collection with `cast-json` when the test expects parsed values on read:

```ts
await CreateField(api, {
	collection: 'test_articles',
	field: 'details',
	type: 'json',
	meta: { special: ['cast-json'] },
});
```

Without `cast-json`, SQLite returns JSON as text while PostgreSQL can already return an object. A fixture can therefore
pass on PostgreSQL and fail on SQLite. Keep metadata explicit when testing its omission or a schema created directly
through the API. The helper preserves that choice.

### API configuration and services

Use [createApiTest](fixtures/environment.ts) to configure a file's API:

- `createApiTest(true)` enables the create-action hook.
- `createApiTest({ hookFixtures: ['roles-continuity-barrier'] })` selects a named hook fixture.
- `createApiTest({ extensions: [...] })` selects packaged extension fixtures. Required extensions must load before cases
  run. Diagnostic cases can declare another expected extension status.
- `createApiTest({ bootstrap: 'fresh' })` exercises bootstrap directly.
- `migrations: ['filename.cjs']` selects custom migrations from [fixtures/migrations](fixtures/migrations).

Redis, SAML, and storage fixtures provision their services only for importing suites. They require Docker even with
SQLite. Login and health tests need none of these services or extension fixtures.

When composing service fixtures, define their configuration before extending with `apiFixtures`. Vitest 3 binds
dependencies when `extend()` runs. Use one environment configuration per file because file fixtures share named slots.
Pass the native `teardownFailures` fixture to `capturePrerequisite()` when composing a resource-owning fixture. This
preserves setup failures and lets all owned resources finish cleanup before teardown errors are reported.

### Database TLS

Use [createDatabaseTlsTest()](fixtures/database-tls.ts) for tests of encrypted database connections. It requires Docker
and `openssl` on the host. Use ordinary API fixtures for tests that do not exercise connection settings.

The fixture starts a separate database service using the selected lane's pinned image. It generates a test CA and a
certificate for the actual endpoint, requires encrypted TCP connections, and configures the compiled API to verify the
CA and server identity. MySQL and MariaDB explicitly enable `DB_SSL__VERIFY_IDENTITY`. The API bootstraps a fresh
database instead of restoring a pristine copy. The fixture owns the service, certificates, databases, and child
processes.

The returned test exposes `api` and `tls`. Use HTTP requests through `api.url` to prove application behavior. A query
through `api.database` uses the harness's connection and does not prove the compiled API's TLS configuration.
`tls.probe(profile)` runs a query through the compiled production database module in an owned child process. It returns
the connection outcome, observed encryption, and resolved dependency versions. Rejections retain the driver's original
error code and message. A crashed or timed-out probe throws instead of counting as an expected connection rejection.

Profiles include `verified` (the default inline CA), `ca-file` (`DB_SSL__CA_FILE`), `connection-string` (PostgreSQL
only), `wrong-ca`, and `plaintext`. Certificate paths and connection details come from the owned fixture. Free-form
`DB_*` environment overrides remain unsupported. See [the TLS suite](routes/database/tls.test.ts) for authenticated
relational writes, explicit vendor applicability, and an independently owned server with a mismatched certificate name.
SQLite has no network database connection and is explicitly excluded.

For a local comparison before and after a driver or Knex upgrade, rebuild each version and run the same suite:

```bash
pnpm install --frozen-lockfile
pnpm test:integration:prepare
pnpm test:integration routes/database/tls.test.ts --vendor all --collect-all

# Select a single connection behavior.
pnpm test:integration routes/database/tls.test.ts --vendor mysql84 -t 'rejects an untrusted CA'
```

Keep both result directories for comparison. Each `*.probe.log` records `DATABASE_TLS_RESULT` with the API-resolved
driver and Knex versions, plus the PostgreSQL connection-string parser resolved by Knex. The PostgreSQL URL case uses
`sslmode=verify-full` and the owned CA in `sslrootcert`. Review API, probe, and service logs together when a case fails.
The full-vendor workflow discovers this suite automatically.

### Vendor exclusions

Use `describeForVendors(name, supportedVendors, reason, body)` beside the affected cases. State the vendor constraint or
coverage limitation in the reason. A bare `.skip` or dynamic skip fails result accounting.

Use sibling applicability groups when cases need different vendor sets. Nested applicability groups can leave a case's
collected mode runnable inside a skipped parent, which the runner rejects.

`supportedVendors` accepts family names, lane keys, or both. The families are `postgres`, `mysql`, `maria`, and
`sqlite`. A family name expands to every lane of that family, so a suite picks up a new lane without edits. Prefer
family names. Name a lane key only when the suite needs exactly one engine line, and say why in the reason. For an
engine feature that only some lanes have, select by capability: `vendorsWith('postgis')` returns the lanes whose image
includes PostGIS.

Inside a test, branch on the family rather than the lane key. [database-vendors.mjs](harness/database-vendors.mjs)
exports `familyOf(vendor)`, `isMysqlFamily(vendor)` for MySQL or MariaDB, and `hasCapability(vendor, capability)`.

### Companion processes and commands

The [Api type](fixtures/environment.ts) exposes owned process helpers:

| Helper                                              | Use                                                                                                 |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `api.start(overrides)`                              | Start a companion API sharing the file's database, storage, and extensions.                         |
| `api.stop(child)`                                   | Stop an owned process and wait for exit.                                                            |
| `api.cli(args, options)`                            | Run the compiled CLI and capture its output and exit status. The default deadline is 25 seconds.    |
| `api.startNode(resolvedEntry, args, { timeoutMs })` | Run an owned Node tool, such as autocannon. Await its `result` and assert the expected exit status. |

Put generated CLI/config files inside `api.directory` so teardown removes them. Use
`api.start(overrides, { absoluteOrigin: true })` when a companion needs its own origin before initialization. A
synchronous `onSpawn` callback can capture startup logs before readiness. Owned tools participate in cancellation and
orphan cleanup.

### Timeouts and environment

Request helpers use a 10-second response deadline and a 30-second total deadline. Batch cases use 120-second limits.
Test bodies default to 30 seconds, hooks to 120 seconds, and bootstrap/API readiness to 90 seconds.

Use these defaults for new cases. If a case times out, identify whether setup, the test body, or a request exceeded its
deadline. Resolve expensive prerequisites through an automatic fixture or native hook before increasing the body
timeout. Ordinary case-specific setup can stay in the body. Keep the operation being tested in the body.

Only increase a timeout when measured execution on the relevant vendors shows a legitimate need. Prefer a per-case
override as the third argument to `test(name, body, timeoutMs)`. Add a short comment explaining the expensive operation
and the reason for the limit. Allow room for normal runtime variation. Do not copy another suite's limit or raise one to
hide an unexplained stall.

File-wide `vi.setConfig({ testTimeout, hookTimeout })` changes are supported when the need applies across the file.
Place them before `initializeFixtures()` and explain the reason. Increase `hookTimeout` for slow automatic setup, not
`testTimeout`. Changing either does not extend request or API-readiness deadlines.

Vitest's reported case duration includes `beforeEach` and `afterEach` hooks and their fixture work. The first case using
a file fixture can therefore report much longer than later cases. Automatic fixture setup runs under the hook deadline.
Lazy fixtures requested by the body use the body deadline. The reported duration alone does not show that a body needs
more time.

Test workers, bootstrap, and base API processes use UTC. Explicit timezone scenarios override only their owned process.
Use real REST/GraphQL requests when testing transport behavior.

## Database initialization and runtime

Testcontainers starts one database engine per vendor invocation using pinned image digests and ephemeral ports. Every
file receives its own database, API process, and storage/extensions directories. SQLite uses a unique file with foreign
keys enabled. Server vendors require the Docker CLI to address the same daemon as Testcontainers.

Once the engine is healthy, the harness reads its version with the engine's own client inside the container and records
it in `container.json`. SQLite records the version bundled with the Node.js runtime in `engine.json`, so a Node.js update
can change a lane's SQLite engine. The run summary lists each lane's engine. The probe has a 30-second deadline and ends
on cancellation. A probe that fails, times out, or is cancelled fails the lane and removes the container.

PostgreSQL lanes with the `postgis` capability create each test database from the image's PostGIS template. Other
PostgreSQL lanes use a plain database. On MySQL and MariaDB lanes, restoration compares an information schema inventory
that adjusts for the engine. A new MySQL lane uses the MySQL 8 inventory, and a new MariaDB lane uses the MariaDB
inventory. MySQL 5.7 is the one exception, because it has no enforced check constraints.

Eligible files restore a pristine initialized database to reduce startup time. PostgreSQL clones a connection-disabled
template, MySQL and MariaDB use their engine's dump/import tools, and SQLite copies a closed database file. The template
belongs to one invocation and is bound to its build, engine, and initialization configuration. Restoration verifies
schema, seed data, and generated-identity state before API startup.

Supported memory-cache, file-limit, and local/S3 settings reuse initialization automatically. Unknown settings, absolute
origins, extensions, and custom migrations use ordinary bootstrap. Test authors use the same fixtures in both cases.
Restoration does not share mutable databases or reset data between cases. `pristine.json` records ownership and
`provisioning.jsonl` records restoration, fallback, and tool outcomes.

The API entrypoint calls production `startServer()`. Its defaults are `SERVE_APP=false` and relative `PUBLIC_URL='/'`.
Absolute-origin fixtures reserve a TCP listener before initialization and forward traffic to the API. Use direct
listeners when testing client-IP and trust behavior.

Bootstrap and CLI commands run the compiled CLI. The harness requires the compiled confined bundle and WASM, rejects
development-child resolution, and records runtime configuration, extension hashes, and diagnostic posture. API and
bootstrap processes use `--no-node-snapshot`, with schema caching enabled. Tests exercise this configured runtime rather
than the full published container image.

## Cleanup and interrupted runs

After cleanup and reporting, each vendor process disconnects from the runner. If it stays alive for another five
seconds, the runner kills it, reports the vendor as failed and checks for leftover resources. With `--collect-all`, the
runner then continues to the next vendor. This deadline does not limit test execution or fixture teardown.

Ctrl+C and SIGTERM cancel the runner and stop owned children. Teardown waits for process exit before deleting databases
and temporary files, escalating to SIGKILL after five seconds. MySQL-family database deletion has a 60-second deadline.
Ordinary administrative queries and PostgreSQL deletion have 10-second deadlines. Testcontainers' resource reaper
handles abandoned containers. Do not disable it.

A forced kill can leave temporary files or other resources. Before deleting leftovers, verify that their owner is no
longer running and consult the records in that run's artifact directory:

| Record                                   | Identifies                                                        |
| ---------------------------------------- | ----------------------------------------------------------------- |
| `*.owner.json`                           | Owned temporary directories and process IDs.                      |
| `container.json`                         | The database container.                                           |
| `*.service.json`                         | Auxiliary service containers.                                     |
| `*.startup.json`, `*.startup.docker-log` | Container startup state, port diagnostics, and Docker log output. |

If startup stopped before the container ID was recorded, its `cairncms.integration.run` label matches the run directory
name. Remove only the resources identified by that run. Never prune unrelated Docker resources.

Ordinary teardown removes temporary data but retains reports and logs. To reclaim space after a completed run, remove
its exact `.artifacts/run-*` directory. After an interrupted run, reconcile its owned resources first. Keep evidence
needed for review before deleting reports.

## Validate harness changes

Run these commands from the repository root:

```bash
pnpm --filter tests-integration typecheck
pnpm --filter tests-integration test:harness

# Requires preparation and Docker. Checks crashes, cancellation, and owned processes.
TEST_DB=sqlite3 pnpm --filter tests-integration test:lifecycle
TEST_DB=postgres18 pnpm --filter tests-integration test:lifecycle

# Requires preparation, Docker, and OpenSSL. Checks services, database TLS, cleanup, and the engine probe.
pnpm --filter tests-integration test:services

# Requires preparation and Docker. Set TEST_DB to the engine under test.
TEST_DB=postgres18 pnpm --filter tests-integration test:restoration
```

Deliberately failing controls under `harness/controls` are excluded from ordinary discovery. Reporting checks verify
that earlier errors remain visible through a pipe while a later case runs. Lifecycle checks verify failure status,
exited children, and removal of owned temporary data. On any server lane they also cover the engine probe's deadline and
cancellation. On `postgres18` they also cover shared-engine loss.

Restoration controls exercise real capture/import, concurrent isolation, corruption rejection, configuration and custom
migration fallback, bootstrap equivalence, crashes, and cancellation. Run them for each supported engine when changing
bootstrap behavior, supported runtime settings, or engine image pins. Set `INTEGRATION_CONTROL_OUTPUT` to retain control
reports. Raw templates are always removed during cleanup.

## Refresh engine pins

Each lane pins its image by digest in [database-vendors.mjs](harness/database-vendors.mjs), so a tag that moves upstream
cannot change what the tests run. Refresh a pin when one of these happens:

- Vendor maintenance ends for the oldest line in a family. Move that family's oldest lane up to the next supported line.
- A new PostgreSQL major reaches general availability, or MySQL or MariaDB ships a new long-term support line. Move that
  family's newest lane up to it. MySQL Innovation releases, MariaDB short-term and rolling releases, and betas or
  release candidates of any engine do not get lanes.
- Patch releases accumulate on a pinned line. Refresh the digest and keep the lane.

To change a pin:

1. Resolve the multi-architecture index digest with `docker buildx imagetools inspect <image>:<tag>` and pin the image
   as `<image>@sha256:<digest>`.
2. Name a new lane after its family and line, such as `postgres18`, `mysql97`, or `maria1011`. Set its `version` label
   to the engine and line, and add the PostGIS line for PostGIS images, such as `PostgreSQL 18 / PostGIS 3.6`. Declare
   each capability the engine supports: `postgis` when the image includes PostGIS, `generated-columns` for stored
   generated columns, and `virtual-generated-columns` for virtual ones. The vendor unit test rejects any other name.
3. Update both matrices in `.github/workflows/ci-tests-api.yml`. Every entry sets `node` to `'24'` or `'26'`. The test
   matrix lists every lane in definition order on Node 24, then the Node 26 lanes. The restoration matrix runs one lane
   per family on Node 24, then the Node 26 lanes. `ci-workflow.test.mjs` names the restoration keys and the Node 26 keys
   of both matrices, so update the test too when one of them changes. Both matrices use each lane's `version` as its
   label, and `ci-workflow.test.mjs` fails until they match.
4. When the newest PostgreSQL key changes, rename every site that names it. Five suites and the applicability control
   run on that single lane: `routes/config/config-settings.test.ts`, `routes/config/config-translations.test.ts`,
   `routes/config/remote-cli.test.ts`, `routes/config/config-extension-settings.test.ts`,
   `logger/config-run-record.test.ts`, and `harness/controls/applicability.case.ts`. The default in `run.mjs`, the
   workflow's validation `TEST_DB`, and several harness checks name it too. Search for the old key across
   `tests/integration`, `.github/workflows`, and `docs` to find them all.
5. Update the lane lists in the [README](README.md) and the contributing docs.
6. Run the restoration controls for every changed pin and a few suites on each changed lane. Confirm that the engine
   each lane records matches the release you expected.
