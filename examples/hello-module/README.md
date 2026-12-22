# Hello module

Hello shows the smallest complete panel module. Its **Hello** menu entry requires the operator role and opens a page with a setup example and a service picker and a **Redeploy** form that asks for confirmation.

## Permissions

- `service:read` lists services through `GET /internal/services` to populate the picker.
- `service:redeploy` calls `POST /internal/services/{id}/redeploy` to force-update the selected service.

## Build and run

Run these commands from this directory on a Swarm manager. Set `PANEL_NETWORK` to the panel's overlay network. The installer uses `modularnost` by default. If the module can run on another node, use a registry image available to every eligible node in both commands and push it before creating the service.

```sh
docker build -t hello-module:latest .
docker service create --name hello_module \
  --network "$PANEL_NETWORK" \
  --label panel.module=hello \
  --env PANEL_CORE_URL="${PANEL_CORE_URL:-http://panel:8080}" \
  hello-module:latest
```

After discovery, open **Modules → Installed** as an administrator and select **Approve permissions** for this module. Then open **Hello** in the panel. See the [module guide](../../docs/modules.md) for discovery and the HTTP contract.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PANEL_CORE_URL` | `http://panel:8080` | Panel URL reachable from the module over the overlay network. |
| `PANEL_MODULE_NAME` | `hello` | Expected module ID. Must match `panel.module`. |
| `ADDR` | `:8080` | HTTP listen address. If you change the port, set the `panel.module.port` service label to match. |

The setup page demonstrates composed forms and navigation. It validates the name and discards submitted values, including passwords. It requires the pending UI 2 composition extension.
