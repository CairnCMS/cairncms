---
title: Files
description: Upload, manage, and serve assets — file metadata via /files and the actual bytes (with on-the-fly image transforms) via /assets.
sidebar:
  order: 4
---

CairnCMS exposes files through two parallel surfaces:

- **`/files`** — the metadata API. CRUD over the `directus_files` system collection: create rows, list and search files, update titles and folder assignments, delete records. Same shape as items endpoints, with multipart upload as the addition.
- **`/assets/<id>`** — the bytes API. Streams the actual file content, with optional on-the-fly image transformations, range support, and content-negotiated format selection.

The two are separate by design: client applications fetch metadata once and then build asset URLs against `/assets/<id>` for the bytes. Caching, content delivery, and transform behavior are properties of the asset surface; everything else is on `/files`.

## The file record

Every uploaded file gets a row in `directus_files` with metadata describing it:

- **`id`** (UUID) — primary key, used in `/assets/<id>`.
- **`storage`** — name of the storage location holding the bytes (matches an entry in `STORAGE_LOCATIONS`).
- **`filename_disk`** — the filename in the storage backend.
- **`filename_download`** — the filename the platform suggests when serving the file as an attachment.
- **`title`**, **`description`**, **`tags`**, **`folder`** — operator-managed metadata.
- **`type`** — the file's MIME type, set from the upload's `Content-Type`.
- **`filesize`**, **`width`**, **`height`**, **`duration`**, **`metadata`** — derived properties extracted at upload time.
- **`uploaded_by`**, **`uploaded_on`**, **`modified_by`**, **`modified_on`** — accountability fields.

`filename_disk` and `uploaded_by` are server-controlled. `filename_disk` is derived from the file's primary key when the bytes are written to storage, and `uploaded_by` is set from the authenticated principal. Attempts to set either field through `POST /files`, `PATCH /files`, or `POST /files/import` are silently stripped from the inbound payload before the row is written; the request still succeeds, but the supplied values do not reach the database. The remaining accountability fields (`uploaded_on`, `modified_by`, `modified_on`) are platform-managed in the normal way (set on insert and update via the existing accountability machinery) and behave the same as on user collections.

The platform does not prevent you from adding fields to `directus_files` through the normal field-creation surfaces. The system collection accepts custom fields the same way user collections do. That said, the cleaner pattern for project-specific metadata is usually a related user collection that references `directus_files` rather than columns added directly to the system collection. Custom fields on `directus_files` can be captured and applied through [config-as-code](/docs/manage/config-as-code/resources/schema/), but they tend to entangle the system collection with project-specific shape in ways that are harder to maintain.

## Upload a file

```http
POST /files
Content-Type: multipart/form-data; boundary=...

------boundary
Content-Disposition: form-data; name="title"

A picture of a cat
------boundary
Content-Disposition: form-data; name="folder"

af8c7b6e-1234-5678-9abc-def012345678
------boundary
Content-Disposition: form-data; name="file"; filename="cat.jpg"
Content-Type: image/jpeg

<binary bytes>
------boundary--
```

The metadata fields come first, then the file part. Order matters because the platform creates the `directus_files` row as soon as the file part begins streaming, so any fields after the file part are not picked up. Common fields:

- **`title`** — defaults to a humanized version of the upload filename if omitted.
- **`description`**, **`tags`**, **`folder`** — set the corresponding metadata.
- **`storage`** — the storage location. Defaults to the first entry in `STORAGE_LOCATIONS`.

Multiple files in one multipart body are supported — each `file` part creates one row. Per-file metadata applies to the next file part to follow it (the platform clears the metadata buffer after each file).

The response is the created file record (or array of records when more than one was uploaded), re-read through any `fields` and `deep` query parameters set on the request:

```json
{
  "data": {
    "id": "f7a8e1d2-3456-7890-abcd-ef0123456789",
    "title": "A picture of a cat",
    "filename_download": "cat.jpg",
    "type": "image/jpeg",
    "filesize": 245132,
    "width": 1920,
    "height": 1080
  }
}
```

For a metadata-only row (no bytes which is useful for importing references to externally-stored files), POST a JSON body instead of multipart. The platform creates the row but does not write to storage. The JSON path requires at least `type` (the MIME type) on the body; without it, the request fails with `INVALID_PAYLOAD`. This shape is rarely the right one; see `POST /files/import` below for the common case of pulling a file from a URL.

## Import from a URL

When the file already lives on the public internet, the import endpoint pulls it down server-side:

```http
POST /files/import
Content-Type: application/json

{
  "url": "https://example.com/cat.jpg",
  "data": {
    "title": "A cat from the internet",
    "folder": "af8c7b6e-1234-5678-9abc-def012345678"
  }
}
```

`url` must be an absolute HTTP or HTTPS URL. `data` is optional and supplies file metadata. Without `data.id`, the endpoint creates a file.

To replace an existing file, put its ID in `data.id`. The file keeps its ID, storage location, and any metadata you leave out of `data`. The server sets `type` from the download's content type.

Replacement requires update permission on the file and on `folder`, `filename_download`, `storage`, and `type`. Any other metadata you supply also requires update permission. Create permission is not required.

The server checks item and field permissions before downloading the file. Missing files and files the user cannot update return the same `403` response. Checks that need the downloaded content, such as content-type validation, run after the download starts.

URL imports are subject to outbound IP validation. By default, loopback ranges, the host's own network interfaces, and the EC2/cloud metadata endpoint at `169.254.169.254` are blocked to prevent server-side request forgery against internal services. Imports that resolve to a denied IP fail at the outbound connection step and return `503 SERVICE_UNAVAILABLE` with a body indicating the import URL could not be fetched. Operators can extend the deny list through the `IMPORT_IP_DENY_LIST` environment variable; see [Configuration](/docs/manage/configuration/) for the exact behavior, including the special meaning of `0.0.0.0`.

This endpoint is convenient for migrating asset references from another system, where re-uploading every file from the client would be slower than letting the server pull them in parallel.

## List and read file metadata

The list and read shapes match the items API:

```http
GET /files?fields=id,title,type,filesize&filter[type][_starts_with]=image/&sort=-uploaded_on
```

```http
GET /files/<id>?fields=id,title,description,uploaded_by.first_name
```

`SEARCH /files` works the same way `SEARCH /items/<collection>` does. Query in the body, with optional `keys` for fetching a specific set of file IDs. See [Items](/docs/api/items/) for the shared semantics.

## Update file metadata

Single record:

```http
PATCH /files/<id>
Content-Type: application/json

{ "title": "A new title", "folder": "<folder-id>" }
```

Batch:

```http
PATCH /files
Content-Type: application/json

{ "keys": ["<id-1>", "<id-2>"], "data": { "folder": "<folder-id>" } }
```

The same three body shapes that work for `PATCH /items/<collection>` apply: array of records (each with `id`), `{ keys, data }`, or `{ query, data }`. See [Items / Update many items](/docs/api/items/#update-many-items) for the full reference.

## Replace file bytes

`PATCH /files/<id>` also accepts multipart bodies, in which case the bytes for the existing record are replaced:

```http
PATCH /files/<id>
Content-Type: multipart/form-data; boundary=...

------boundary
Content-Disposition: form-data; name="title"

Updated title
------boundary
Content-Disposition: form-data; name="file"; filename="updated.jpg"
Content-Type: image/jpeg

<new bytes>
------boundary--
```

The file ID and asset URL stay the same. The replacement gets a new `filename_disk`. If users still see the old version, clear cached copies of the asset URL.

If CairnCMS logs a warning that it couldn't remove the previous version, the replacement is already saved. Use the file ID in the warning to check the original storage location for the old file and its previews.

## Delete files

```http
DELETE /files/<id>
```

Deletes the file from CairnCMS and removes the original and its previews from storage.

Batch deletes accept the same three body shapes as items:

```http
DELETE /files
Content-Type: application/json

["<id-1>", "<id-2>", "<id-3>"]
```

Deleting a file that is referenced by another row in the data model defaults to clearing the reference (`SET NULL`). For collections where the file should not silently disappear, set the relation's `On Delete` to `RESTRICT` so the delete is blocked while references exist. See [Files](/docs/guides/files/) for the operator-side configuration.

If a delete returns a storage error, the file may already be gone from CairnCMS while the original or its previews remain in storage. A storage error doesn't stop the rest of a batch. Check the storage location for each file in the request.

## Serve an asset

```
GET /assets/<id>
GET /assets/<id>/<filename>
HEAD /assets/<id>
```

Streams the bytes for the file with the given ID. `<filename>` in the path is optional and ignored for resolution. It exists so URLs can carry a sensible filename for download tools and web crawlers without the client needing to look up `filename_download` first.

The default response is `Content-Disposition: inline` (the browser displays the file rather than offering it for download). Pass `?download` to override:

```
GET /assets/<id>?download
```

`HEAD /assets/<id>` returns the same headers without the body, useful for size checks and inspecting `Content-Type`, `Content-Length`, and `Last-Modified` before deciding whether to fetch.

You can request part of an original file using the `Range` header. For example, `Range: bytes=0-1023` requests the first 1,024 bytes. The server responds with `206 Partial Content` and includes `Content-Range` and `Content-Length` for the bytes returned. Video players use this to seek without downloading the entire file. For transformed images, the server ignores `Range` and returns the complete image with `200 OK`.

`Cache-Control` is set from `ASSETS_CACHE_TTL` (default `30d`). Asset URLs are immutable in practice — replacing a file's bytes via `PATCH /files/<id>` produces a new `filename_disk` but the asset URL stays the same, so cache invalidation has to come from the operator side.

## Image transformations

Image assets can be transformed on the fly through query parameters on `/assets/<id>`. Two ways to specify the transformation: a preset key, or a free-form transform query.

### Preset keys

The platform ships seven built-in keys for common thumbnail sizes:

| Key | Operation |
|---|---|
| `system-small-cover` | 64×64, cropped to cover. |
| `system-small-contain` | width 64, scaled to fit. |
| `system-medium-cover` | 300×300, cropped to cover. |
| `system-medium-contain` | width 300, scaled to fit. |
| `system-large-cover` | 800×800, cropped to cover. |
| `system-large-contain` | width 800, scaled to fit. |
| `system-kanban-cover` | 250×150, cropped to cover. Used for Kanban card images. |

Built-in keys work in every transformation mode.

```
GET /assets/<id>?key=system-medium-cover
```

Operators can define additional preset keys through **Settings > Project Settings > Files & Storage** (the `storage_asset_presets` setting). The same `?key=<name>` shape works for project presets.

`?key` cannot be combined with any other transformation parameter. If you need a different transform than what a preset offers, drop the `key` and supply the parameters directly.

### Free-form parameters

Five direct parameters cover the common cases:

```
GET /assets/<id>?width=600&height=400&fit=cover&format=webp&quality=80
```

- **`width`**, **`height`** — output dimensions in pixels. Either or both can be set.
- **`fit`** — one of `cover`, `contain`, `inside`, `outside`. Defaults to `cover` when both `width` and `height` are set.
- **`format`** — `jpg`, `png`, `webp`, `tiff`, `avif`, or `auto` (see below).
- **`quality`** — output quality, 1-100. Encoder-specific; for JPEG and WebP, 80 is a reasonable default.
- **`withoutEnlargement`** — when `true`, prevents scaling images smaller than the target dimensions up.

### Advanced transforms

For operations beyond resize-and-format, the `transforms` parameter takes a JSON array of one or more operation tuples:

```
GET /assets/<id>?transforms=[["resize",{"width":600,"fit":"inside"}],["blur",2],["grayscale"]]
```

Each entry is `[<operation>, <args>?]`. The API accepts a fixed set of Sharp operations rather than arbitrary Sharp methods. Unsupported operations are rejected, and `ASSETS_TRANSFORM_MAX_OPERATIONS` limits each request to five operations by default. Project presets support additional operations. See [Transformation Presets](/docs/guides/settings/#files-and-storage).

By default, a request that uses `transforms` needs a user token or a logged-in session. A static token or a token from `/auth/login` works, and app access is not required. Requests without one are rejected, unless the project allows public advanced transformations (see below). The caller still needs permission to read the file.

### Format auto-negotiation

`format=auto` selects the output format based on the request's `Accept` header and the source image:

- AVIF if the client advertises `image/avif`.
- WebP if the client advertises `image/webp` and not AVIF.
- PNG if the client advertises neither and the source format supports transparency (AVIF, WebP, TIFF), so alpha channels survive the conversion.
- The source's own format otherwise.

Sources with an unknown or unsupported type are not transformed at all; the original file is served unmodified. Modern browsers get the efficient formats; everything else gets an image that still looks like the original. PNG output is larger than JPEG, so clients that previously received the JPEG fallback may see bigger responses. The response includes `Vary: Accept` so caches and CDNs return the right variant per client.

### Size limit

`ASSETS_TRANSFORM_IMAGE_MAX_DIMENSION` (default `6000`) limits transformations, in pixels per side:

- A source image larger than the limit on either side isn't transformed. The original can still be downloaded.
- A resize whose output would be larger than the limit on either side is rejected. This covers `width` and `height`, presets, and the built-in keys, so a `contain` key can be rejected for a very tall or very wide image.

Both checks use the image's own dimensions after EXIF orientation, not the stored `width` and `height`. Rejected requests return `ILLEGAL_ASSET_TRANSFORMATION`. A `transforms` list with operations beyond one resize and format conversion is checked against the source limit only.

### Time limit

`ASSETS_TRANSFORM_TIMEOUT` sets the processing timeout for each image transformation. CairnCMS rounds it to the nearest
second, between 1 and 3,600 seconds, so the default of `7500ms` becomes 8 seconds.

A transformation that times out returns `503 SERVICE_UNAVAILABLE`, and it leaves no cached preview.

### Project-level transform policy

The **`storage_asset_transform`** project setting controls which transformations are accepted:

- **`all`** — any transformation parameters are accepted. Requests without a user token or session can't use `transforms` unless `storage_asset_public_transforms` is `true`.
- **`presets`** — only the system keys and the configured `storage_asset_presets` keys are accepted. Arbitrary `width`, `height`, and so on are rejected.
- Any other value — only the system keys work. Project presets and arbitrary parameters are rejected.

These modes apply to every caller, including administrators. A new installation starts with `none`, so only the system keys work until an administrator chooses another mode. Upgraded installations keep their stored setting.

The **`storage_asset_public_transforms`** setting (**Allow Public Advanced Transformations** in Project Settings) lets requests without a token use `transforms`. It defaults to `false` and only applies when `storage_asset_transform` is `all`. Turning it on doesn't make private files public, because file permissions still apply.

The `presets` setting is the right hardening choice for public-facing deployments where you want to bound the set of asset variants the server is willing to compute.

## Storage locations

`STORAGE_LOCATIONS` lists the configured locations; each entry has its own `STORAGE_<NAME>_*` configuration block (see [Configuration](/docs/manage/configuration/)). The `directus_files.storage` field on each row records which location holds the bytes for that file.

When uploading without a `storage` field, the platform writes to the first entry in `STORAGE_LOCATIONS`. To upload to a non-default location, include `storage=<name>` as a multipart field before the file part.

Multi-location setups support per-file backend choice (some files on local disk, others in S3) without the client needing to know the storage details — `/assets/<id>` resolves through the row's `storage` value automatically.

## Permission semantics

File metadata permissions are role-driven the same way item permissions are. Permissions are checked against the `directus_files` system collection:

- **Read** — what fields and rows the role can list and fetch through `/files`. Asset access through `/assets/<id>` checks the same read permission against the file's row.
- **Create** permission is required for `POST /files` and URL imports without `data.id`. Requests without it return `403`.
- **Update** permission is required for metadata edits and file replacement, including URL imports with `data.id`.
- **Delete** — required for `DELETE /files`.

Same-origin authenticated browser clients can fetch protected assets without attaching a token. The refresh-token cookie set during login is used to look up the session and authorize the asset request, which is the path the first-party admin app uses for protected asset loads. Cross-origin clients and server-to-server callers still need an `Authorization: Bearer` header (the `?access_token=` query parameter is also supported for compatibility, but not preferred — see [Authentication / Attaching a token](/docs/api/authentication/#attaching-a-token)).

For asset URLs that should be reachable without a token, configure read permission for the Public role on `directus_files`. Be specific about the filter — granting `read all` to Public exposes every file the platform has stored.

## GraphQL

`directus_files` is part of the system schema, so file metadata operations live on `/graphql/system`:

```graphql
query {
  files(filter: { type: { _starts_with: "image/" } }, limit: 20) {
    id
    title
    width
    height
  }

  files_by_id(id: "<id>") {
    id
    title
    description
  }
}

mutation {
  update_files_item(id: "<id>", data: { title: "Updated" }) {
    id
    title
  }

  delete_files_item(id: "<id>") {
    id
  }
}
```

Upload itself is a multipart-file operation that does not fit GraphQL's single-document model. Use `POST /files` (multipart) or `POST /files/import` (JSON) for the actual upload, then use GraphQL for any subsequent metadata manipulation.

The asset surface (`/assets/<id>`) is REST-only. There is no equivalent in GraphQL, since GraphQL fields are not designed to return raw bytes.

## Where to go next

- [Items](/docs/api/items/) — the shared CRUD shape that `/files` follows.
- [Filters and queries](/docs/api/filters-and-queries/) — the query DSL used to filter files in `/files` listings.
- [Files](/docs/guides/files/) — the operator-side configuration of folders, presets, and storage backends.
- [Configuration](/docs/manage/configuration/) — `STORAGE_LOCATIONS`, `ASSETS_*` variables, and per-driver settings.
