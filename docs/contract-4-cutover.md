# Contract 4 cutover

**Hold distribution on Contract 3.** Test the complete set on a separate Swarm.
Discovery lists services across the Swarm, even on other overlays.

## Before switching

1. Record panel and agent digests, stack files, service IDs, labels, grants,
   volume names and placement. Pause installs, builds, deploy hooks and updates.
2. Stop writers. Back up the entire [panel data directory and keys](operations.md#backup-and-restore),
   Builder state, Metrics SQLite and other module volumes. Keep keys separately.
   Restore copies on the intended nodes and check login, apps and history.
3. Stage immutable panel, example and module images outside stable distribution.
   Pull each digest on every target architecture. Run both examples against the
   candidate panel. Compare each official image's live `/manifest` with its
   [catalog entry](catalog.md) including name, version, contract and both
   permission sets. Check install kind and set the minimum panel version to the
   first supporting release. Never reuse a Contract 3 release tag.

## Upgrade

1. Keep modules stopped while upgrading panel and agents together. Verify
   login and service listing before starting modules.
2. In manual stack files replace `panel.module=true` with `panel.module=<id>`
   using the former `panel.module.name`. Remove that name label and
   `panel.module.version`. Keep the port override, overlay, volume bindings and
   matching `PANEL_MODULE_NAME`. Use the new image and [Contract 4 API](modules.md).
   For managed installs use the matching catalog bundle and preserve its data.
3. Wait for discovery. Review each grant in **Modules → Installed**. Revoke
   stale approvals. Approve only the required and chosen optional permissions.
   Check denial after revocation and access after reapproval. Changing the
   service ID requires a fresh review. Follow [retained data recovery](catalog.md#retained-data-in-contract-4)
   for a replacement installation. A changed digest cannot claim old data.
4. Verify Hello, both charts, a Builder deploy and image update, and Metrics
   samples from before and after the upgrade. Check settings and secrets after
   reinstall. Repeat from empty storage with no modules.

## Distribution and rollback

Keep installs paused during the switch. The panel reads the catalog from
`module-catalog/main` and the two permission formats are incompatible.
After the final digest checks, publish module images, switch panel, agents and
examples together, then publish the matching catalog last. Check a fresh catalog
install before resuming writes. Update the contract status at that point.

On failure freeze writes, revert any changed distribution pointers and stop
the new services. Restore pre-upgrade volumes and keys together with the old
images, labels and stacks. Never run old binaries against migrated databases.
Check login, grants, app mappings and history before reopening access. Reconcile
any Swarm changes since the snapshot separately.

## Candidate record · [#365](https://github.com/modularnost/panel/issues/365)

Single-manager Linux/amd64 Swarm, local builds. Panel and examples `0e550a8`,
Builder `79eccfb` (0.1.0), Metrics `357c7a9` (0.4.1), catalog `9fc76dc`.

| Check | Observation |
| --- | --- |
| Empty panel volume | Authenticated module list returned `[]`. |
| Upgrade from panel `247ad92` and Metrics `220b41b` | Approved legacy Metrics collected samples. Recreated Metrics with the new label on the same volume. Metrics and both examples were pending, then served UI 2 after approval. The oldest sample matched across the upgrade. |
| Rollback | Started the old panel and Metrics on separate copies of the stopped pre-upgrade volumes. Admin authentication succeeded and Metrics returned to `ready`. |
| Manual reinstall | A digest-pinned probe saw empty settings and a missing secret under its new service ID. Explicit restore recovered both. |
| Builder [#34](https://github.com/modularnost/builder_module/pull/34) | Separate Swarm test deployed two prebuilt digests through the panel API, preserving the service ID across state reload. Git build and catalog install remain unverified together. |
| Catalog [#5](https://github.com/modularnost/module-catalog/pull/5) | Both captured manifests passed schema and panel catalog checks. Anonymous GHCR manifest requests returned 404 for both provisional digests. |

**Release blocked.** Replace provisional pins and the old minimum panel version,
repeat the checks with published artifacts and record the results before switching.
