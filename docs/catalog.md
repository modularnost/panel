# Module catalog

For the coordinated upgrade, see the [Contract 4 checklist](contract-4-cutover.md).

Administrators can browse the curated
[module catalog](https://github.com/modularnost/module-catalog) under
**Modules → Catalog**. A module is an ordinary Swarm service. See
[modules.md](modules.md) for the module contract and manual installation.

Open **Module details** on a catalog card to review its maintainer, catalog
version, permissions, source, and documentation. On the **Installed** tab, the
same control shows the installed version, Swarm service, and permissions. A
ready module with a menu page has an **Open** action. Administrators see the
catalog description on both tabs when the installed module is listed there.

## Installing modules

Choose **Install** on a compatible catalog entry, review the version and permissions, and confirm. Use **Installation guide** if the entry provides manual instructions. For a third-party or private image, use **Install from image**. See [Private registry images](operations.md#private-registry-images) for pull credentials.

The panel fetches the catalog hourly. If a refresh fails, cached entries remain visible and installations wait for a successful refresh. **Installed** shows the cluster's modules.

The catalog ID becomes the `panel.module` label. The catalog title is for browsing.
The panel checks the pinned image digest and compares the manifest name, version,
contract and both permission sets with the approved entry. A mismatch blocks access.
Catalog installation grants required permissions. Enable optional permissions later
under **Modules / Installed**. Modules installed from an image require separate approval.

For Contract 4 entries, keep `schema_version` at 1. Set `name` to the exact manifest
display name and `requires.contract` to 4. Supply both permission lists, for example
`"permissions":{"required":["stats:read"],"optional":[]}`. For managed installs,
`install.version` must match the manifest and `install.image` must include the digest.

A module with a data volume stays on its selected Swarm node. Removing its service keeps the volume and placement for reinstallation.

The catalog offers installation for supported Swarm services and stacks and
links to guides for manual entries. The panel skips entries that use an installation
kind it does not support so administrators can still install other modules.
Installed modules are discovered from service labels in the cluster. For modules installed outside the catalog, open **Modules → Installed** as an administrator and select **Approve permissions** to grant required and selected optional permissions. **Revoke** clears the approval.

Administrators can run preflight for a `swarm_stack` entry through the API. The
panel finds its Swarm overlay, validates the bundle manifest and file paths
from the approved image digest, and checks any registry credential requirement
declared by the bundle. The preflight response reports the panel's overlay
network.

The catalog stack entry point is a service named `module` listening on port
`8080`. The panel assigns the approved catalog image to that service, joins it
to the panel overlay, and waits for all services and the module manifest. Sidecar images use SHA-256
digests. Supported service settings are `image`, `command`, `entrypoint`,
`environment` with literal values, and `healthcheck`.

See [Swarm resources](swarm-resources.md#api-and-catalog-bundles) for secrets, configs and volumes in catalog bundles.

## Install Builder from the catalog

See the [Builder setup and registry guide](builder.md#install-builder-from-the-catalog) for prerequisites and installation.

## Bundled examples

These ship in the panel's own repository because they are documentation: they
are tested against the current core and updated in the same commit whenever the
module contract changes.

| Module | Permissions | What it does |
| --- | --- | --- |
| [hello](../examples/hello-module) | `service:read`, `service:redeploy` | The smallest working module: manifest, one page, one action |
| [metrics](../examples/metrics-module) | `stats:read` | Demonstrates `stats:read`. The panel already shows these numbers on its Resources page — copy this as a skeleton, do not install it expecting a feature |

## Community modules

| Module | Repository | Install from the catalog | Permissions |
| --- | --- | --- | --- |
| Metrics | [modularnost/metrics_module](https://github.com/modularnost/metrics_module) | Swarm service using the pinned catalog image | `stats:read` |
| Builder | [modularnost/builder_module](https://github.com/modularnost/builder_module) | [Set up Builder](builder.md#install-builder-from-the-catalog) using the pinned catalog bundle | `service:read`, `service:create`, `service:image:update` |

## Adding your module

For inclusion in the panel's Catalog, open a pull request in
[modularnost/module-catalog](https://github.com/modularnost/module-catalog).
Its README documents the catalog schema, the approved image digest, and the
option to link to a manual installation guide.

When publishing a module:

- the repository is public and the image is published somewhere anyone can pull
  from;
- the `README` says what the module does and which permissions it asks for;
- `permissions` in the catalog entry match the module's manifest exactly. Administrators see those permissions before installing.

Keep the description to one line. This is an index, not a showcase.

## `community` vs `verified`

Every new entry starts as **community**. The manifest sets its permissions
and the minimum role for each UI contribution.

**verified** is for a module maintained by Modularnost or whose source has been
reviewed by its maintainers. Use a release tag; use an image digest for
third-party modules whenever one is available.

## Before you install anything

A module you install is code running inside your cluster. Check:

- **the permissions it asks for.** They are visible on the panel's Modules page
  after installation, and should be in its README before. A metrics module that
  wants `service:redeploy` is asking for more than its job needs;
- **who publishes the image**, and whether the tag is pinned. A moving `:latest`
  from a stranger means whatever they push next runs on your servers;
- **that the port is not published.** A module belongs on the overlay network,
  reachable only through the panel.

A module never gets `docker.sock`. Everything it can do to the cluster goes
through the core's internal API, limited to the permissions the manifest requests and the panel has approved —
which is what makes reading that list worth the minute it takes.

### Retained data in contract 4

Removing a module keeps its panel settings and encrypted secrets. Administrators
can review them under **Modules → Installed → Retained module data**. The list
shows installation details only. Back up SQLite and the [encryption key](operations.md#backup-and-restore) separately.

To restore, reinstall the same module ID with the original SHA-256 image digest
and installation method (catalog or manual). For manual installs, pin the image
by digest. Choose **Restore** and confirm the new Swarm service ID. The panel
moves both settings and secrets together. Recovery requires an empty destination
and a verified source digest. Review permissions separately.

**Delete data** requires confirmation and permanently removes only the selected
installation's settings and secrets from the panel database. Docker volumes,
other installations and existing backups are unaffected.
