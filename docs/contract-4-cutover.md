# Contract 4 cutover

Panel 0.14.0 ships with Contract 4 and UI 2. Use [Builder 0.2.0](https://github.com/modularnost/builder_module/releases/tag/v0.2.0)
and [Metrics 0.5.0](https://github.com/modularnost/metrics_module/releases/tag/v0.5.0).
Panel 0.13.x and older cannot load the shared catalog. Pin compatible images
until you upgrade. Test on a separate Swarm because discovery spans overlays.

## Before switching

1. Record panel and agent digests, stack files, service IDs, labels, grants,
   volume names and placement. Pause installs, builds, deploy hooks and updates.
2. Stop writers. Back up the entire [panel data directory and keys](operations.md#backup-and-restore),
   Builder state, Metrics SQLite and other module volumes. Keep keys separately.
   Restore copies on the intended nodes and check login, apps and history.
3. Check third-party modules for Contract 4 support. Pin the new images by
   digest and keep the old digests for rollback.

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

## Rollback

On failure, freeze writes and stop the new services.
Restore pre-upgrade volumes and keys together with the old
images, labels and stacks. Never run old binaries against migrated databases.
Check login, grants, app mappings and history before reopening access. Reconcile
any Swarm changes since the snapshot separately.

## Verification · [#365](https://github.com/modularnost/panel/issues/365)

The release order was Builder and Metrics, [catalog](https://github.com/modularnost/module-catalog/pull/5),
then [Panel 0.14.0](https://github.com/modularnost/panel/releases/tag/v0.14.0).
Both module manifests matched the published catalog entries.

| Linux/amd64 Swarm check | Result |
| --- | --- |
| Single manager, panel `40f7ffa` edge | An empty install listed no modules. After upgrading from `247ad92`, both examples and Metrics served UI 2 after approval. All 10 original samples remained among 101 rows. |
| Recovery | A replacement service saw no settings or secret before explicit restore. Restoring the pre-upgrade volumes recovered UI 1, the Metrics grant and history. |
| Builder `9ea3409` edge | Two HTTPS Git builds updated the same service ID. A webhook replaced the container and kept the second revision. |
| Manager and worker, panel `40f7ffa` built as 0.14.0 | Installed both published modules through the public catalog. Builder verified the private registry and worker pull. Both modules reached `ready` and served UI 2. |
| Published Panel 0.14.0 | After updating both agents and the panel, both modules retained catalog approval and served UI 2. A separate clean install via public `install.sh` in `existing-swarm` mode resolved the release digest for panel and agent. Login, service listing and both catalog entries worked. |
