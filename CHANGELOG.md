# Changelog

All notable changes to CairnCMS are documented in this file. Releases are listed in reverse chronological order.

CairnCMS uses the Semantic Versioning number format (`MAJOR.MINOR.PATCH`) but does not promise strict SemVer compatibility. See the [versioning policy](https://cairncms.dev/docs/manage/upgrades/#versioning-policy) for deprecation windows and the cases where minor or patch releases can include breaking changes.

## [1.9.0]

### Potential Breaking Changes

- Bumped the Node.js baseline to 24 as announced in 1.8.0. If you run the server or `cairncms` CLI on the host, install Node.js 24 (24.16.0 or later) or Node.js 26 (26.1.0 or later) before upgrading. The official image meets this requirement. (#409)
- Removed compatibility code for MySQL 5.7 and PostgreSQL 10 and 11, as announced in 1.8.0. Upgrade your database to a [supported version](https://cairncms.dev/docs/manage/configuration/#supported-versions) before upgrading CairnCMS. (#435)

### New Features

- Added item and collection links to Flow notifications. (#403)
- Added Node.js 26 support. (#415)

### Fixes & Improvements

- Expanded linting for correctness, platform boundaries, and tests. (#387)
	- Upgraded ESLint and expanded lint coverage. (#386)
	- Enforced lint and TypeScript suppression rules. (#388)
	- Enabled preset lint rules for TypeScript and Vue. (#389)
	- Flagged unapproved outbound HTTP clients in API code. (#390)
	- Flagged optional API security context and restricted app validator imports. (#393)
	- Kept concealed fields masked when queries use nested aliases. (#397)
	- Caught unhandled promises with type-aware linting. (#416)
	- Checked switch cases and error handling with ESLint. (#417)
	- Flagged unnecessary conditions with ESLint. (#422)
	- Flagged focused tests, skipped tests, and missing assertions. (#424)
- Preserved raw edits in Flows and Insights. (#406)
- Showed SSO failure warnings by default. (#407)
- Showed app-only bundles as browser extensions. (#408)
- Bumped the Node.js baseline to 24. (#409)
- Prevented file loss during replacement. (#414)
- Migrated the Cloudinary storage driver to the official SDK. (#418)
- Documented and tested Supabase Storage with the S3 driver. (#419)
- Updated the Azure Blob Storage SDK and fixed partial downloads. (#420)
- Upgraded the Google Cloud Storage SDK and removed deprecated dependencies. (#421)
- Cancelled outstanding block transfers when an Azure upload fails. (#423)
- Fixed byte range requests for original files and transformed images. (#426)
- Upgraded to TypeScript 6 and updated Node.js types. (#427)
- Checked permissions before cleanup and email delivery. (#428)
- Kept other storage locations available when one fails to initialize. (#429)
- Fixed published package contents and shared dependency versions. (#430)
- Let extensions be created with pnpm 11 and 12. (#431)
- Upgraded the workspace to pnpm 12. (#432)
- Stopped storage reads on disconnect and kept partial previews out of the cache. (#433)
- Updated dependencies. (`vite`, `cross-spawn`, `engine.io`, `ws`, `postcss-selector-parser`, `terser`, `semver` #434)
- Removed compatibility code for MySQL 5.7 and PostgreSQL 10 and 11. (#435)

## [1.8.1]

### Fixes & Improvements

- Validated geometry field types before building columns. (#364)
- Fixed blank calendar labels when templates use multiple fields from the same relation (thank you, @Prashaxt). (#372)
- Excluded collection folders from Flow trigger collection lists (thank you, @Prashaxt). (#373)
- Selected users for query deletes with the caller's permissions. (#377)
- Fixed config apply outcome reporting. (#380)
- Improved exception typing and error handling. (#366)
	- Typed exception details throughout the API. (#365)
	- Typed the exceptions context for server extensions. (#376)
	- Prevented validation errors from exposing sensitive values. (#378)
	- Fixed GraphQL error reporting and validation diagnostics. (#379)
- Fixed item pages for primary keys containing commas. (#381)
- Fixed Flow editor refresh and save behavior. (#382)
- Accepted GeoJSON strings in spatial filters. (#383)
- Gave storage ranges explicit start and end bounds. (#385)
- Enforced case-insensitive prefix and suffix rules in filters and validation. (#394)
- Fixed startup warnings and error messages for custom migrations. (#396)
- Showed a case-sensitivity tip when creating a collection. (#398)
- Saved field positions when creating collections and fields. (#401)

## [1.8.0]

### Potential Breaking Changes

- Ran SQLite on Node's built-in driver. SQLite deployments now require Node.js 22.13.0 or later. Host installs on an older release must update Node.js before upgrading. The official image already meets this. (#321)
- Capped image resize output and restricted public advanced transformations. Under "Allow all transformations", authenticate `transforms` requests or enable Allow Public Advanced Transformations in Project Settings. Raise `ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION` for oversized sources or resize outputs, including thumbnails. New installations default to disabled transformations, configurable in Project Settings. (#327)

### New Features

- Added Albanian as a UI language. (#356)
- Managed public advanced transformations with config-as-code. (#358)

### Fixes & Improvements

- Defined database version support and refreshed compatibility coverage. (#304)
	- Repaired and refreshed the development database services. (#303)
	- Refreshed the integration test matrix to supported database lines. (#309)
	- Updated PostgreSQL and MySQL database drivers. (#311)
	- Added integration coverage for database TLS connections. (#312)
	- Recognized PostgreSQL 18 virtual generated columns. (#313)
	- Scaffolded new projects on PostgreSQL 18 with PostGIS 3.6. (#318)
	- Upgraded Knex to 3.3.0 and fixed relational sort pagination. (#319)
	- Ran SQLite on Node's built-in driver. (#321)
	- Published database support guidance. (#322)
- Aligned request URL parsing with the router. (#325)
- Capped image resize output and restricted public advanced transformations. (#327)
- Bumped vue-i18n to 11.4.18 and rendered the date picker label as text. (#329)
- Stopped WebSocket item validation at the first invalid element. (#333)
- Sped up schema cache reads. (#334)
- Corrected SDK Node.js requirements and updated the minifier. (#348)
- Avoided repeated mail setup checks. (#354)
- Enforced read permissions when selecting records for update or delete. (#355)
- Reused S3 connections and cleaned up failed asset responses. (#357)
- Updated dependencies. (`sharp` #320, `dompurify` #326, `happy-dom` #328, `joi` #330, `undici` #331, `source-map-js` #332, `zod` #335, `tinymce` #336, `follow-redirects` #337, `node-forge` #338, `vite` #339, `shell-quote` #340, `body-parser` #341, `decode-uri-component` #342, `nodemailer` #343, `sanitize-html` #344, `fast-uri` #345, `stream-json` #346, `postcss-selector-parser` #347, `vitest` #349, `@aws-sdk/client-s3` #350, `@aws-sdk/lib-storage` #350, `@aws-sdk/client-sesv2` #350, `colord` #351, `qs` #352, `tsup` #353)

### Deprecations

- Deprecated relational-field sorting on MySQL 5.7, and field metadata, snapshots, and schema apply on PostgreSQL 10 and 11, versions their vendors no longer maintain. Upgrade to a supported version of the same database, following the vendor's upgrade guide. Eligible for removal in 1.9.0 or later, no sooner than 2026-12-11. (#322)
- Deprecated running CairnCMS on Node.js 22 and on Node.js 24 releases before 24.16.0. Node.js 22 reaches end of life on 2027-04-30. Use Node.js 24.16.0 or later. The official image moves to Node.js 24 when support is removed. Eligible for removal in 1.9.0 or later, no sooner than 2026-12-11. (#324)

## [1.7.0]

### Potential Breaking Changes

- Restricted and deprecated the hash utility endpoints. REST and GraphQL calls now require admin credentials. (#280)
- Wrote per-collection schema snapshots to config trees. `GET /config/snapshot` without `manifest_version`, and CLI snapshots into a directory without a manifest, now include schema. Applying one to another instance also applies its schema, and is refused if the two instances run different releases or database vendors. Request `manifest_version=2`, or pre-create a version 2 manifest, to capture without schema. (#293)

### New Features

- Unified schema management with config-as-code. (#289)
	- Added portable folder references to schema snapshots. (#288)
	- Rechecked schema state and reported apply failures. (#290)
	- Loaded schema files from version 3 config trees. (#291)
	- Wrote per-collection schema snapshots to config trees. (#293)
	- Previewed schema changes in config-as-code plans. (#294)
	- Created missing folders referenced by a schema. (#300)
	- Applied schema and configuration together through the local CLI. (#301)
	- Applied schema and configuration over HTTP in one request. (#307)
	- Captured and applied schema-managed config trees remotely. (#308)
- Added SDK commands for config-as-code snapshot and apply. (#314)


### Fixes & Improvements

- Documented the release compatibility and deprecation policy. (#277)
- Restricted and deprecated the hash utility endpoints. (#280)
- Denied permissions whose dynamic variable paths no longer exist. (#281)
- Deleted shares when their collection is dropped. (#282)
- Restored SQLite foreign keys after a failed schema apply. (#284)
- Returned a clear error when deleting an item that other items reference. (#285)
- Protected folders referenced by nested fields. (#287)
- Applied collection changes consistently in schema snapshots. (#295)
- Prevented crafted query keys from corrupting the server process. (#296)
- Prevented schema attribute changes from deleting fields or relations. (#297)
- Preserved omitted meta and schema properties when applying a schema. (#298)
- Warned before dropping a table with no collection record. (#299)
- Bumped isolated-vm to 6.2.0. (#305)
- Prevented malformed request URLs from crashing the API or leaking credentials. (#315)

### Deprecations

- Deprecated the REST and GraphQL hash utilities and SDK `generateHash` and `verifyHash` commands. Verifying a caller-supplied hash can tie up server memory and time, and applications can hash values themselves. Hash and verify values in your own application with an Argon2 package. Eligible for removal in 1.8.0 or later, no sooner than 2026-11-27. (#280)
- Deprecated the legacy `GET /permissions/me` endpoint, which returns `204 No Content`. Remove any calls to this empty endpoint. For item permission checks, use `GET /permissions/me/{collection}/{key}`, or `GET /permissions/me/{collection}` for singletons. Eligible for removal in 1.8.0 or later, no sooner than 2026-11-27. (#286)
- Deprecated version 1 as the default format for new schema snapshot files, stdout, and `GET /schema/snapshot` without a `version`. Version 2 records upload folders by folder key, so snapshots move between instances. Request a version explicitly to keep a format. Re-snapshotting an existing file keeps its version, and `?version=1` keeps the current format. Eligible to change to version 2 in 1.8.0 or later, no sooner than 2026-11-27. (#288)
- Deprecated `cairncms schema snapshot`, `cairncms schema apply`, `POST /schema/diff`, `POST /schema/apply`, and SDK `schemaDiff` and `schemaApply`, which the unified config-as-code workflow replaces. Use `cairncms config snapshot` and `cairncms config apply`, the `/config/*` endpoints, or SDK `configSnapshot` and `configApply`. Follow the manual adoption guide for existing artifacts. `GET /schema/snapshot` and SDK `schemaSnapshot` remain supported. Eligible for removal in 1.8.0 or later, no sooner than 2026-11-27. (#310, #314)

## [1.6.2]

### Fixes & Improvements

- Updated the Docker image to Node 22.23.4 and refreshed its Alpine CA bundle. The image no longer trusts certificates issued under the compromised eMudhra intermediate CAs. Pull the new image and recreate containers. Installs that run CairnCMS on their own Node should update to Node 22.23.4 or later on 22.x, 24.22.1 or later on 24.x, or 26.12.1 or later on 26.x. (#302)

## [1.6.1]

### Fixes & Improvements

- Updated dependencies. (#249, #255, #252, #256, #257, #258, #259, #260, #261, #262, #263, #264, #265, #266, #267, #268, #269)
- Preserved explicit error statuses in blocking flows. (#270)
- Ordered extension-settings config state by code unit. (#271)
- Rejected filters that reference removed relations. (#272)
- Enforced the Run Script timeout on unresolved promises. (#273)
- Fixed relation and cache invalidation during schema apply. (#274)

## [1.6.0]

### Potential Breaking Changes

- Use server-computed permissions in item editors. Custom nested-write clients may now receive 400 for conflicting parent links or 403 for key-only children without child-update or relationship-read access. Omit parent links and adjust grants. Related-item update hooks must read IDs from `meta.keys`, and key-only no-ops no longer emit update events. (#239)
- Bumped maplibre-gl to 6.11.2. MapLibre GL JS 6 requires WebGL2, so browsers or devices without WebGL2 can no longer display the map interface or map layout. (#241)
- Bumped sharp to 0.35.4. Deployments built against a globally installed libvips now require libvips 8.18.6 or later. They must also update libheif to 1.23.2 or later. Deployments using sharp's bundled binaries need no additional library update. (#243)
- Bumped nanoid to 5.1.16. The GraphQL `utils_random_string` mutation now rejects `length: 0` and negative lengths with `INVALID_PAYLOAD`. Zero previously selected the 32-character default. Omit `length` for that default, or provide an integer from 1 to 500. (#244)

### New Features

- Expanded and improved config as code, including:
	- Version 2 manifests and HTTP snapshot and apply endpoints. (#184)
	- Remote snapshot and apply from the CLI. (#227)
	- Folder hierarchy synchronization. (#230)
	- Project settings synchronization. (#231)
	- Extension settings with secret placeholders. (#234)
	- Custom translation strings. (#236)
- Modernized API integration testing. (#245)

### Fixes & Improvements

- Fixed between filter input values. (#222)
- Corrected null and empty filter flag semantics. (#223)
- Forwarded initialization errors from database connection hooks. (#238)
- Use server-computed permissions in item editors. (#239)
- Bumped maplibre-gl to 6.11.2. (#241)
- Bumped @xmldom/xmldom override to 0.8.15. (#242)
- Bumped sharp to 0.35.4. (#243)
- Bumped nanoid to 5.1.16. (#244)
- Retired the blackbox test harness. (#246)

## [1.5.0]

### Potential Breaking Changes

- Added cross-instance coordination for scheduled flows and extension hooks. When `MESSENGER_STORE` is `redis`, CairnCMS now admits at most one replica for each scheduled occurrence. This change upgrades node-cron from 3 to 4. Node-cron 3 normalized some day and month steps from the wrong starting value, expanded wrapping weekday ranges incorrectly, and ignored the intended behavior of `W` and `#`. CairnCMS does not rewrite stored schedules, so review and correct affected expressions before upgrading. Redis messaging deployments require Redis 6.2 or a compatible server for scheduling. The API remains available with an older server, but scheduled flows and extension hooks are disabled until the server supports coordination. Do not run old and upgraded replicas together because old replicas do not participate in coordination and can duplicate scheduled work. Stop every old replica before starting the upgraded fleet. (#200)
- Moved custom translation strings to a first-class collection. The `directus_settings.translation_strings` field is removed and the app screen moves to Settings > Translations. The migration copies existing strings automatically. API, SDK, and extension code that reads or writes `settings.translation_strings` must switch to the collection, and bookmarks to `/settings/translation-strings` move to `/settings/translations`. If the legacy data holds entries the new collection cannot represent, or key/language pairs the database collation treats as equal, the migration stops without changing the source data so those entries can be reconciled first. (#205)
- Enforced GraphQL query limits and introspection controls. Operators whose clients send GraphQL documents above `5000` tokens must raise `GRAPHQL_QUERY_TOKEN_LIMIT` before upgrading. When `GRAPHQL_INTROSPECTION=false`, clients that depend on `Did you mean` validation suggestions must handle errors without them. (#209)
- Resolved the client IP only from trusted proxies. Operators behind a reverse proxy who have not set `IP_TRUST_PROXY`, or who use `IP_CUSTOM_HEADER` without trusting that proxy, must set `IP_TRUST_PROXY` to the proxy's exact address or subnet before upgrading. Use a comma-separated list for multiple proxies or `loopback` for a same-host proxy. (#210)

### New Features

- Added cross-instance coordination for scheduled flows and extension hooks. (#200)
- Cached Data Studio requests with automatic purging. (#203)
- Moved custom translation strings to a first-class collection. (#205)
- Added realtime WebSocket support, including:
	- Item-protocol subscriptions, authentication, and cross-instance delivery. (#214)
	- GraphQL subscriptions. (#216)
	- The realtime JavaScript SDK and documentation. (#217)
	- Bounded SDK message buffering and resilient reconnection. (#218)

### Fixes & Improvements

- Moved the update check from API startup to `cairncms start`. (#204)
- Fixed the OpenAPI request body schema for item creation. (#207)
- Enforced GraphQL query limits and introspection controls. (#209)
- Resolved the client IP only from trusted proxies. (#210)

## [1.4.0] - 2026-08-10

### New Features

- Add configurable query limit defaults and maximums. (#177)
- Add item create, update, and delete operations to the confined extension host. (#180)

### Fixes & Improvements

- Refuse system and internal collections as top-level targets of confined `host.items`. (#175)
- Fix empty File Library exports when exporting all items. (#179)
- Paginate flow logs in the sidebar. (#182)
- Use the correct endpoints and item routes for system collections, and confirm before deleting a kanban group. (#185)
- Update dependencies. (#186, #187, #188, #189, #190, #191, #192, #193, #194, #195, #196)

## [1.3.1] - 2026-07-17

### Fixes & Improvements

- Bump minimatch to 9.0.7. (#154)
- Bump ws to 8.21.0. (#156)
- Bump tar to 7.5.16. (#157)
- Bump dompurify to 3.4.11. (#158)
- Bump happy-dom to 20.10.6. (#159)
- Bump uuid to 11.1.1 and @sendgrid/mail to 8.1.6. (#160)
- Redact secret-bearing values in flow log and Run Script output. (#163)
- Bump js-yaml to 4.2.0. (#161)
- Bump joi to 17.13.4 and handle recursive diff validation errors. (#162)
- Bump esbuild to 0.25.12 and tsx to 4.20.6. (#164)
- Bump @babel/core to 7.29.6. (#165)
- Fix accordion field groups rendering empty values on initial load. (#166)
- Prevent cached webhook flows from sharing request context. (#167)
- Fix nested collection metadata handling during schema apply. (#168)
- Redact secrets from REST and GraphQL error sinks. (#173)

## [1.3.0] - 2026-07-12

### Breaking Changes

- Remove host Node and OS details from `/server/info` (REST and GraphQL). Admin callers no longer receive the `node` and `os` blocks, and GraphQL queries for those fields now error. The product version is still available to admins as `cairncms.version`. If your tooling read host metrics from this endpoint, source them from your host or infrastructure layer instead. (#136)
- Store replacement file bytes under a fresh `filename_disk` (`<id>-<nonce><ext>`) while new uploads keep the initial `<id><ext>` name. This lets failed replacements preserve the existing row and bytes. Tooling that constructs storage object names from file IDs should read the current `filename_disk` from `/files/<id>` or serve bytes through `/assets/<id>` instead. (#137)

### New Features

- Add expand/collapse for collection items in the data model. (#135)
- Add `FILES_MAX_UPLOAD_SIZE` and `FILES_MIME_TYPE_ALLOW_LIST` upload limits. (#137)
- Add declared extension settings and their management surface. (#134)
- Add the item-view extension type for split panes in the item editor. (#147)

### Fixes & Improvements

- Declare axios as a runtime dependency of the composables package. (#129)
- Localize the empty-text fallback in the presentation-notice interface. (#131)
- Fix the metric panel's abbreviate-value option defaulting to on. (#132)
- Improve custom options-component detection for setup-based Vue components. (#133)
- Harden file upload and replacement failure handling. (#137)
- Markdown headings rendered in the app no longer get generated DOM IDs. (#138)
- Translate field names in the collection folder dialog. (#139)
- Bump @sindresorhus/slugify to 2.2.1. (#140)
- Optimize countDistinct aggregation on primary key fields. (#141)
- Segment the response cache key by authorization context. (#144)
- Deny the IPv6 unspecified address in outbound-request IP validation. (#145)
- Bump form-data to 4.0.6, 3.0.5, and 2.5.6. (#146)
- Bump vite to 6.4.3. (#148)
- Bump undici to 6.27.0. (#149)
- Bump nodemailer to 9.0.1. (#150)
- Override tmp@0.0.33 to 0.2.7. (#151)
- Polish the extensions page detail dialog and settings menu. (#152)

## [1.2.0] - 2026-06-18

### Breaking Changes

- Update the Vue baseline to 3.5 and migrate the extensions SDK build to `@vitejs/plugin-vue`. Rebuild app extensions against the new baseline. (PR #120)

### New Features

- Add a sandboxed runtime for confined server extensions, covering operations, endpoints, hooks, and bundles. (PR #115)
- Show confined extension status, declared capabilities, and the sandbox posture in the admin extensions view. (PR #115)
- Add a full-screen toggle to collection pages. (PR #113)

### Fixes & Improvements

- Fix an empty preview box when batch-editing files. (PR #114)
- Fix inviting users from the user directory. (PR #114)
- Fix list panel edits for system collections. (PR #114)
- Restyle the admin app with a neutral theme. (PR #113)
- Fix default value handling in the raw editor and exposed batch editing state to interface components. (PR #116)
- Reduce spurious column alters during field updates. (PR #117)
- Fix unknown filter and sort fields returning internal errors. (PR #118)
- Fix automatic image format conversion destroying transparency. (PR #119)
- Isolate app extension loading so one failing extension cannot break the others. (PR #115)
- Fix shared-dependency externalization for app extensions in production builds. (PR #115)
- Escape line and paragraph separators when generating the extensions entrypoint. (PR #121)

## [1.1.0] - 2026-05-28

### New Features

- Add a Cache toggle for webhook flows. (#93)
- Accept multipart schema-diff uploads on `/schema/apply`. (#94)
- Add an optional pressure-based rate limiter. (#95)
- Add folder navigation to file and image selectors. (#98)
- Add Kanban layout for grouped collection views. (#99)
- Add bar chart, line chart, pie chart, and meter panels to Insights. (#100)
- Enable `.cjs` and `.mjs` custom migration files. (#89)
- Build new API extensions as ESM by default. (#101)

### Fixes & Improvements

- Fix admin UI edge cases. (#74, #103, #104, #105, #107)
- Fix OAuth2 and OpenID refresh-token persistence for existing SSO users. (#75)
- Clear cached item responses after permission changes. (#77)
- Apply relational field presets when creating nested items. (#79)
- Wait for field metadata before rendering form fields. (#80)
- Resolve aliased fields in display templates and CSV exports. (#82)
- Accept `offset=0` in sanitized REST queries. (#84)
- Stop numeric search from matching hex, binary, exponent, and infinity values. (#85)
- Close the database connection after bootstrap completes. (#87)
- Stop asset preset resolution from changing the input transform array. (#90)
- Clean up extension build config loading, Rollup warnings, and shared package metadata. (#91, #92)
- Stop publishing test files in API and workspace package builds. (#102)
- Fix Kanban drag-and-drop when no sort field is configured. (#106)
- Prevent partial relation PATCH requests from crashing the API. (#110)
- Keep `format: auto` asset preset negotiation isolated per request. (#111)
- Update dependencies. (#108)
- Return the same forbidden response for invalid invite-accept tokens and account states. (#109)

## [1.0.0] - 2026-05-19

### Highlights

First public release of CairnCMS. 🎉

CairnCMS 1.0.0 is a GPLv3 fork of Directus v10. The data model, REST and GraphQL APIs, auth flow, permissions, and admin app remain broadly compatible with Directus v10 so existing Directus v10 frontends and integrations should require little or no change.

This release includes modernization, a new look and features, as well as a broad security-hardening pass.

### Project Identity And Packaging

- **License.** GPLv3, replacing BUSL-1.1.
- **Telemetry removed.** No phone-home and no opt-out flag is needed.
- **Package scope.** First-party packages publish under `@cairncms/*`.
- **CLI binaries.** `cairncms` replaces `directus`; the extension CLI is `cairncms-extension`.
- **Vendored format-title.** `@cairncms/format-title` replaces `@directus/format-title`.
- **Local TypeScript config.** Replaces the previous `@directus/tsconfig` shared package.
- **First-party Mapbox styles.** Default basemaps now use Mapbox stock styles, removing the dependency on Directus-owned Mapbox style UUIDs.
- **Rebranded admin theme.** New brand identity throughout the admin app.

### Runtime And Compatibility

- **Node 22 baseline.** Minimum Node 22.0.0. (Node 20 is EOL)
- **pnpm 10.x baseline.** Minimum pnpm 10.0.0.
- **Supported database vendors in CI.** SQLite, PostgreSQL, MySQL, and MariaDB.
- **Vendors dropped from CI.** Oracle, Microsoft SQL Server, and CockroachDB still work in code but are no longer covered by automated tests.

### New In CairnCMS

- **Config-as-code.** Roles and permissions can be exported to and applied from a versioned YAML directory.
- **`cairncms init` scaffold.** `npx cairncms init <project>` generates a self-contained Docker Compose project with admin credentials, `.env`, and a starter README.
- **Public-role sentinel.** The unauthenticated public role is represented by a reserved UUID row instead of `NULL`, which simplifies permission uniqueness and removes duplicate-permission merging behavior.
- **First-party JavaScript SDK.** `@cairncms/sdk` is a composable REST and GraphQL client vendored from `@directus/sdk`, with `createCairnCMS` and `CairnCMSClient` as the CairnCMS-facing names.
- **Official Docker images.** Multi-arch images publish to Docker Hub at `cairncms/cairncms` and GHCR at `ghcr.io/cairncms/cairncms`.
- **Documentation overhaul.** Documentation was rewritten end-to-end into Getting started, Guides, Develop, Manage, API reference, and Contributing sections.

### Breaking Changes

- **Run Script capability narrowed.** The `exec` flow operation now runs in an `isolated-vm` sandbox with no `require()` or host APIs. `FLOWS_EXEC_ALLOWED_MODULES` is removed; pre-1.0 flows that loaded modules need to be rewritten.
- **Legacy webhooks removed.** The Settings > Webhooks page and `directus_webhooks` collection are gone. Flows are the supported path. Existing records are not auto-migrated. The removal migration logs them at WARN level for manual recreation.

### Migrating From Directus 10

These are the changes operators coming from Directus 10 need to account for. Anything not listed here is preserved as-is.

- **Refresh-token cookie name.** `cairncms_refresh_token` replaces `directus_refresh_token`. Set `REFRESH_TOKEN_COOKIE_NAME=directus_refresh_token` only if you need compatibility with existing Directus 10 browser cookies; preserving active sessions also requires valid session records and the same `SECRET`.
- **Messenger namespace.** Redis messenger channels now default to `cairncms` instead of `directus`. If you run a mixed Directus/CairnCMS Redis-messenger deployment during migration, set `MESSENGER_NAMESPACE=directus`.
- **`/server/info` payload.** The top-level `directus` key is now `cairncms`. Update consumers of `response.data.directus.version`.
- **SDK factory and client type.** `createCairnCMS` replaces `createDirectus`; `CairnCMSClient` replaces `DirectusClient`. Schema-mirror types and command names are unchanged.
- **Docker paths.** Container working directory and default storage paths now live under `/cairncms` instead of `/directus`. Update bind mounts. Base image: `node:22-alpine`.
- **Database table names preserved.** `directus_users`, `directus_roles`, and the rest of the system tables keep their names. GraphQL system schema names and OpenAPI identifiers derived from those tables are also preserved.

### Coming From Directus 11

Directus 11 projects can usually reuse their application tables and content with CairnCMS because CairnCMS exposes collections through REST, GraphQL, files, auth, permissions, flows, and the admin app.

Start with the database schema and content you control. Then recreate or review CairnCMS system configuration in the admin app. Pay particular attention to roles and permissions, because Directus 11 stores access rules through policies and additive permission aggregation while CairnCMS follows the Directus 10 role-permission model.

Review flows, dashboards, presets, extensions, and Directus 11-specific features before relying on them in CairnCMS. Treat application data as the portable part and system configuration as a migration step.

### Security Hardening

This release includes a broad security pass across inherited Directus surfaces as well as CairnCMS-specific changes. The most important changes are:

- Auth surfaces avoid account-state disclosure where unauthenticated callers could distinguish suspended, invited, or unknown accounts.
- SSO redirects are constrained to safe local paths and parser-bypass regressions are covered.
- Server-side file imports validate outbound IPs at connection time and block loopback, host-interface, and metadata endpoints by default.
- Read-derived query features cannot be used as oracles for unread or concealed fields, including search, sort, group, aliases, and value-derived aggregates.
- Flow revisions redact known secret-bearing keys and values propagated from those keys into later operation options.
- First-party admin surfaces no longer put bearer tokens in generated asset or export URLs.
- GraphQL introspection-off mode also gates SDL export surfaces.

### Fixes

- Fixed date-only fields shifting by one day in non-UTC timezones.
- Restored default `DB_CLIENT=sqlite3` bootstrap in the published image.
- Returned controlled errors for malformed inputs on `/auth/password/reset` and `/utils/hash/verify`.
- Rejected unknown sort field names before SQL generation.
- Rejected non-object filter query inputs before recursive parsing.

<details>
<summary>Detailed advisory coverage</summary>

- Removed CORS origin fallback to a permissive wildcard. `CORS_ENABLED=true` now requires an explicit `CORS_ORIGIN`.
- Gated OAuth2 and OpenID Connect state cookies on `REFRESH_TOKEN_COOKIE_SECURE`.
- Multiple rounds of dependency updates resolving published CVEs.
- Replaced `vm2` with `isolated-vm` in the Run Script flow operation.
- Redacted tokens in flow logs (GHSA-f24x-rm6g-3w5v / CVE-2025-53886).
- Send password reset email to the stored address rather than the supplied input (GHSA-qw9g-7549-7wg5 / CVE-2024-27295).
- Collapsed suspended-user login and refresh errors into invalid credentials (GHSA-jgf4-vwc3-r46v / CVE-2024-39896).
- Excluded `/auth` responses from the response cache (GHSA-cff8-x7jv-4fm8 / CVE-2024-45596).
- Sanitized condition operation validation errors in flow responses (GHSA-fm3h-p9wm-h74h / CVE-2025-30353).
- Added `Cross-Origin-Opener-Policy` header to `/auth` routes (GHSA-8m32-p958-jg99 / CVE-2026-35408).
- Stripped server-controlled fields from file metadata writes (GHSA-393c-p46r-7c95 / CVE-2026-39942).
- Canonicalized IPv4-mapped IPv6 addresses before deny-list check in file imports (GHSA-wv3h-5fx7-966h / CVE-2026-35409).
- Memoized GraphQL `server_health` resolver per request (GHSA-6q22-g298-grjh / CVE-2026-35441).
- Masked concealed fields in aggregate query results (GHSA-38hg-ww64-rrwc / CVE-2026-35442).
- Removed CairnCMS version string from unauthenticated admin bundle (GHSA-5mhg-wv8w-p59j / CVE-2024-27296).
- Validated post-SSO redirect target in OAuth2 and OpenID login flows (GHSA-fr3w-2p22-6w7p / CVE-2024-28239).
- Validated post-SSO redirect target in SAML login flow (GHSA-3573-4c68-g8cc / CVE-2026-22032).
- Canonicalized post-SSO redirect targets to local paths across SSO login flows (GHSA-3573-4c68-g8cc / CVE-2026-22032, GHSA-fr3w-2p22-6w7p / CVE-2024-28239).
- Moved outbound HTTP IP validation to connection time (GHSA-8p72-rcq4-h6pw / CVE-2024-39699).
- Restricted `_in` / `_nin` filter operators with empty arrays (GHSA-hxgm-ghmv-xjjm).
- Masked concealed fields routed through query aliases (GHSA-p8v3-m643-4xqx / CVE-2024-34708).
- Deduplicated GraphQL aggregate field selections (GHSA-7hmh-pfrp-vcx4 / CVE-2024-39895).
- Validated share role and target share authority on create and update (GHSA-pmf4-v838-29hg / CVE-2025-24353).
- Extended outbound IP deny-list to the full loopback range (GHSA-68g8-c275-xf2m / CVE-2024-46990).
- Validated preset ownership on create and update (GHSA-3fff-gqw3-vj86 / CVE-2024-6534).
- Redacted `access_token` query parameter from request logs (GHSA-vw58-ph65-6rxp / CVE-2024-47822).
- Scoped the search query parameter to fields the caller is permitted to read (GHSA-7wq3-jr35-275c / CVE-2025-30352).
- Avoided opening storage read streams for asset `HEAD` requests (GHSA-rv78-qqrq-73m5 / CVE-2025-30350).
- Validated asset transform args before opening the source stream (GHSA-j8xj-7jff-46mx / CVE-2025-30225).
- Removed version string from OpenAPI spec responses (GHSA-rmjh-cf9q-pv7q / CVE-2025-53887).
- Required authentication and target collection/item read for manual flow triggers (GHSA-7cvf-pxgp-42fc / CVE-2025-53889).
- Cleaned the `fields` array on permissions for deleted fields (GHSA-9x5g-62gj-wqf2 / CVE-2025-64746).
- Excluded concealed fields from the search query parameter (GHSA-8jpw-gpr4-8cmh / CVE-2025-64748).
- Closed user-enumeration on the password reset request endpoint (GHSA-jr94-gj3h-c8rf / CVE-2026-26185).
- Concealed sensitive fields in revision history (GHSA-mvv8-v4jj-g47j / CVE-2026-39943).
- Added parser-bypass regression coverage for SSO redirect validation (GHSA-cf45-hxwj-4cfj / CVE-2026-35410).
- Gated GraphQL SDL specs on `GRAPHQL_INTROSPECTION` (GHSA-wxwm-3fxv-mrvx / CVE-2026-35413).
- Deduplicated GraphQL read resolver invocations within a request (GHSA-ph52-67fq-75wj / CVE-2026-35441).
- Removed access tokens from admin asset URL generation (GHSA-2ccr-g2rv-h677 / CVE-2024-28238).
- Closed DOM XSS in layout option template inputs (GHSA-9qrm-48qf-r2rw / CVE-2024-6533).
- Expanded sensitive-key coverage in flow log redaction.
- Returned controlled errors for malformed inputs on `/auth/password/reset` and `/utils/hash/verify`.
- Set `X-Content-Type-Options: nosniff` on all responses.
- Removed stale `super_admin_token` parameter from the `/server/info` spec.
- Rejected value-deriving aggregate operations on concealed fields at the query layer.
- Scoped metadata `filter_count` search to fields the caller is permitted to read.
- Send user invites to the stored account email rather than the supplied input.
- Redacted secrets from prior step outputs when persisting flow revisions.
- Removed access tokens from admin export URLs.
- Required field-read permission for sort and group query operands.
- Rejected sort and group on concealed fields at the query layer.

</details>

### Acknowledgements

The CairnCMS codebase originated in Directus v10. Thanks to the Directus team and contributors for the work the project is built on.
