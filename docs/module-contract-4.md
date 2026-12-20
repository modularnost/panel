# Module contract 4

**Status: Accepted. Candidate under verification.**

Contract 3 remains in distribution until [cutover](contract-4-cutover.md). Unchanged HTTP, authentication and UI rules carry forward. Ship the panel, examples, Builder, Metrics and catalog together. Drop contract 3 and its aliases at cutover. Preserve user data.

## Discovery and access

The Swarm label `panel.module` holds the stable module ID (`^[a-z][a-z0-9-]{0,62}$`). Only the port is optional (`panel.module.port`, default 8080). The sole required endpoint is `GET /manifest`.

```json
{
  "contract": 4,
  "name": "Metrics",
  "version": "1.0.0",
  "permissions": {"required": ["stats:read"], "optional": []},
  "contributions": [{"slot": "nav", "title": "Metrics", "path": "/", "role": "viewer"}]
}
```

Only `contract`, display `name` and `version` are required. Background modules can omit contributions. Modules may include a description.

The core enforces contribution roles on pages and actions, and checks module grants on every core call. Missing required grants leave the module pending. Missing optional grants disable only the affected features. Authenticated modules can always read their ID, contract and granted, pending and denied permissions via `GET /internal/self`.

## Core API

Paths are relative to `/internal`. Use Docker IDs for service operations. Return explicit resource objects, including the ID on creation, and wrap lists in `items`.

| Request | Permission |
| --- | --- |
| `GET /services`, `GET /services/{id}` | `service:read` |
| `POST /services` | `service:create` |
| `POST /services/{id}/redeploy` | `service:redeploy` |
| `PUT /services/{id}/image` | `service:image:update`, only for services the module created |
| `GET /stats` | `stats:read` |
| `POST /ui/changed` | Own declared pages only |

Errors use HTTP status and JSON with a stable `error.code`, readable `error.message` and optional `error.fields` keyed by field name.

## Settings and secrets

The panel stores one JSON settings document per module and encrypts secrets separately. The authenticated installation determines the namespace. Modules define, validate and migrate settings and keep their own operational data and history.

| Request | Data |
| --- | --- |
| `GET`, `PUT /internal/settings` | Entire settings document |
| `GET`, `PUT`, `DELETE /internal/secrets/{key}` | One secret |

Uninstall retains settings and secrets by default. Purging them requires explicit confirmation. Reinstallation must verify ownership before restoring access to retained data.

## UI 2

Keep the existing blocks and slots. Service tabs receive `id`, `name` and `stack` as display context. Forms send JSON strings, booleans for switches, numbers for numeric fields and string arrays for multiselects. Add `number`, `multiselect`, `textarea` and `password`. Never prefill stored secrets. Omitting a secret keeps it unchanged.

Actions may return `message`, `refresh` or `navigate.path` within the module. Validation errors use `error.fields`.

## Events (follow-up)

Modules declare event types and titles in manifest `events`. Under `/internal`, `GET /events/types` lists visible types and `GET /events` supports cursor-based long polling (`event:read`). Consumers persist cursors and tolerate duplicates. The core limits retention and reports expired cursors.

`POST /events` requires `event:publish`. The publisher supplies a declared type, schema version and data. The core assigns ID, time and source (`core` or `module:<id>`) and filters delivery by permission.

## Verification

See the [author guide](modules.md) and [published schemas](../api/modules/). CI checks specification drift and validates both examples.
