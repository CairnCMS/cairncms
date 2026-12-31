---
title: Operations
description: The built-in actions available inside flows, including data CRUD, conditions, scripts, emails, and HTTP requests.
sidebar:
  order: 2
---

Operations are the individual steps inside a flow. CairnCMS ships with a built-in set of operations covering data work, branching, communication, scripting, and HTTP. Custom operations can be added through the extension system.

Every operation appends a value to the [data chain](/docs/guides/flows/#the-data-chain) under its own key. Operations that do not produce data still append `null` so that downstream operations can reference them predictably.

Filter flows use the database connection supplied by the event. When that connection is a transaction, database work on it shares the transaction's commit or rollback. A non-blocking flow starts when its action event is emitted and runs on a fresh connection. Whether that emission follows the outer commit depends on the emitting path (see [action hook timing](/docs/develop/extensions/server-extensions/hooks/#action-hooks)).

Exception: a data operation that resolves **Permissions** for `$public` or a specific role reads through a root connection. On single-connection SQLite, use a non-blocking Event trigger for that operation during a role write to avoid deadlock.

## Condition

Routes execution to the success or failure path based on a filter rule.

- **Condition Rules** — a filter rule evaluated against the data chain

Use this when a flow needs to branch on data the trigger or earlier operations produced. The condition does not generate data of its own; it appends `null` regardless of which path is taken.

If the filter rule itself is misconfigured, the operation appends a debug array describing the misconfiguration.

When used at the end of a flow on a Filter (blocking) Event hook trigger, a failure-path Condition cancels the triggering operation. If that operation supplied a transaction, its writes roll back with it.

## Run Script

Runs custom JavaScript inside an isolated V8 sandbox.

The sandbox is fully isolated from the host: no file system access, network access, or `require()` of built-in or external modules. The script receives the data chain as its argument and returns a JSON-serializable value, which is appended under the operation key. A `console` shim is available and routes to the platform logger.

`process.env` and `$env` contain the same [allow-listed variables](/docs/manage/configuration/#flows). Neither includes flow secrets.

A script error follows the operation's failure path. If a Filter flow ends in failure, it cancels the triggering operation. Database work in a supplied transaction rolls back.

The isolate has a configurable memory and time budget, set via `FLOWS_RUN_SCRIPT_MAX_MEMORY` (default 32, MB) and `FLOWS_RUN_SCRIPT_TIMEOUT` (default 10000, ms). Scripts that exceed either limit are aborted.

## Create Data

Creates one or more items in a collection.

- **Collection** — the target collection
- **Permissions** — the role whose permissions the operation runs under
- **Emit Events** — whether to fire event hooks for this create
- **Payload** — the data to insert

Appends an array of created item IDs.

## Choosing items for a data step

Use **IDs** to read, update, or delete specific items. An ID can be text or a number, including `0`. If an earlier step returns an empty list of IDs, the data step returns `[]` and continues without reading or changing any items. If it supplies `null`, empty text, or an invalid ID, the step takes its failure path.

Update Data and Delete Data fail if you fill in both **IDs** and **Query**. To use the IDs, clear **Query**. To select items by query, leave **IDs** blank and supply a filter, search term, or limit.

For example, to update only the paid orders in a list, put the order IDs in an `_in` filter and add `status = paid` to the same query. The step needs read access to those orders and both fields. For a large list, check that the [query limit](/docs/api/filters-and-queries/#pagination) covers the orders you want to update.

## Read Data

Reads items from a collection by ID or query.

- **Collection** — the source collection
- **IDs** — specific item IDs to fetch
- **Query** — a filter rule for selecting items
- **Permissions** — the role whose permissions the operation runs under
- **Emit Events** — whether to fire event hooks

One ID returns one item. Multiple IDs or a query alone return a list. You can use **Query** alongside IDs to choose the fields you get back. Leave both fields blank to list items up to the query limit.

## Update Data

Updates one or more items in a collection by ID or query.

- **Collection** — the target collection
- **IDs** — specific item IDs to update
- **Query** — a filter rule for selecting items to update
- **Payload** — the partial update to apply
- **Permissions** — the role whose permissions the operation runs under
- **Emit Events** — whether to fire event hooks

Returns the updated ID for a single ID, or a list of IDs for multiple IDs or a query. If you leave **Payload** blank on an otherwise valid step, it makes no changes and returns `null`.

## Delete Data

Deletes items from a collection by ID or query.

- **Collection** — the target collection
- **IDs** — specific item IDs to delete
- **Query** — a filter rule for selecting items to delete
- **Permissions** — the role whose permissions the operation runs under
- **Emit Events** — whether to fire event hooks

Returns the deleted ID for a single ID, or a list of IDs for multiple IDs or a query.

For all four data operations, **Emit Events** controls whether the operation fires its own event hooks. Turn it off when this operation might trip the same flow that contains it, to prevent infinite loops.

## Send Email

Sends one or more emails through the configured email provider.

- **To** — one or more email addresses
- **Subject** — the email subject
- **Type** — `markdown`, `wysiwyg`, or `template`
- **Body** — the email body (when Type is `markdown` or `wysiwyg`)
- **Template** — the name of an installed email template (when Type is `template`; defaults to `base`)
- **Data** — variables to pass into the template (when Type is `template`)

Appends `null`.

## Send Notification

Sends an in-app notification to one or more users.

- **Users** — one or more user UUIDs
- **Subject** — the notification subject
- **Message** — the notification body
- **Collection** — optional. With an Item, clicking the notification opens that item. On its own, it opens the collection. For a singleton, leave Item blank.
- **Item** — optional item key. Without a Collection, an app path starting with `/`, such as `/settings/flows`, opens that page instead.
- **Permissions** — the role whose permissions the operation runs under

Recipients open the item with their own permissions.

When Collection or Item is a template, a value that resolves to an empty string or `null` leaves that option unset, and any preset in the role's notification permissions still applies. A value missing from the data chain resolves to the text `undefined`, so pass an empty string or `null` to leave the option unset.

Appends an array of notification IDs.

## Webhook / Request URL

Sends an HTTP request and adds the response status, headers and body to the data chain under the operation key.

- **Method** — the HTTP method. Defaults to GET.
- **URL** — the target URL
- **Query Parameters** — CairnCMS URL-encodes each name and value and appends them after any existing parameters.
- **Headers** — request headers
- **Request Body** — the data to send

To choose which fields a [webhook](/docs/guides/flows/triggers/#webhook) returns, add a [Transform Payload](#transform-payload) step after the request. Set the trigger's Response Body to that step's key.

See [Outgoing webhooks](/docs/guides/flows/webhooks/#outgoing-webhooks) to send a request when an event occurs.

### Flow secrets

A flow secret lets each instance supply its own URL, header value or query parameter value. The flow stores only the secret's name.

#### Send a bearer token

1. Under Headers, add a row and enter `Authorization` in the Header field.
2. At the end of the Value field, choose Flow secret from the dropdown.
3. Enter a name such as `PAYMENTS_AUTH` or select Fill with Suggested Name. Use uppercase letters, digits and underscores.
4. Copy the [environment variable name](/docs/manage/configuration/#flows) below the field (`CAIRNCMS_FLOW_PAYMENTS_AUTH` in this example). Set it to `Bearer <token>` on each instance, replacing `<token>` with that instance's API token.

The step sends the variable's full value in the `Authorization` header. If the variable is missing or empty, the step follows its failure path without sending a request.

## Trigger Flow

Runs another flow and optionally passes data to it. The other flow must use the **Another flow** trigger.

- **Flow** — the UUID of the flow to trigger
- **Payload** — the JSON to pass to the other flow's `$trigger`
- **Iteration Mode** — when the payload is an array: `parallel` (default; runs all in parallel), `serial` (runs one after another), or `batch` (runs in batches)
- **Batch Size** — the batch size when Iteration Mode is `batch` (defaults to 10)

Appends the other flow's response, when one is configured. If the other flow has no Response Body, this operation appends `null`.

If the payload is an array, the other flow runs once per array item using the configured iteration mode.

## Sleep

Pauses the flow for a configured number of milliseconds.

- **Milliseconds** — how long to sleep

Appends `null`. Use sparingly; long sleeps tie up flow workers.

## Transform Payload

Builds a custom JSON object that subsequent operations can reference.

- **JSON** — the object to build, with [data chain variables](/docs/guides/flows/#data-chain-variables) for dynamic values

Appends the resulting object.

This operation is useful for stitching together values from earlier operations into a single shape, such as preparing the body of a webhook request or the payload for a Create Data operation.

## Log to Console

Writes a message to the server-side console and to the flow's logs.

- **Message** — the message to log

Appends `null`. The message itself is visible only in the flow's logs and in the server output, not in the data chain.

This is the primary debugging tool for flows.
