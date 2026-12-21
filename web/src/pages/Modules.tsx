import { EmptyState } from "../components/EmptyState";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Outlet } from "react-router";
import { api, call, retryableQueryError } from "../api/client";
import type { RetainedModule } from "../api/generated";
import { RefreshWarning } from "../components/RefreshWarning";
import { atLeast, useMe } from "../auth";
import { moduleCatalogQuery, modulePath, permissionDescription, slot } from "../modules";
import { Button, LinkButton } from "../components/Button";
import { useDialogs } from "../components/Dialogs";
import { Icon } from "../components/Icon";
import { Tab, Tabs } from "../components/Tabs";

export function Modules() {
  const me = useMe();
  const admin = atLeast(me.data?.role, "admin");
  const [tabActions, setTabActions] = useState<HTMLDivElement | null>(null);
  return (
    <div className="modules-page">
      <header className="modules-heading">
        <h1>Modules</h1>
        {admin && (
          <LinkButton variant="outlined" to="/install-module">Install from image</LinkButton>
        )}
      </header>
      {admin && (
        <div className="module-tabs-row">
          <Tabs label="Modules">
            <Tab to="/modules/catalog" end>Catalog</Tab>
            <Tab to="/modules" end>Installed</Tab>
          </Tabs>
          <div ref={setTabActions} />
        </div>
      )}
      <Outlet context={tabActions} />
    </div>
  );
}

export function InstalledModules() {
  const me = useMe();
  const queryClient = useQueryClient();
  const admin = atLeast(me.data?.role, "admin");
  const { confirm } = useDialogs();
  const catalog = useQuery({ ...moduleCatalogQuery, enabled: admin });
  const entries = admin ? catalog.data?.modules : undefined;

  const modules = useQuery({
    queryKey: ["modules"],
    queryFn: () => call(api.listModules()),
  });
  const uninstall = useMutation({
    mutationFn: (name: string) => call(api.uninstallModule(name)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["modules"] }),
  });
  const changePermissions = useMutation({
    mutationFn: ({ name, permissions }: { name: string; permissions?: string[] }) =>
      permissions ? call(api.approveModulePermissions(name, { permissions })) : call(api.revokeModulePermissions(name)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["modules"] }),
  });

  if (modules.isPending) return <p role="status">Loading installed modules…</p>;
  if (modules.isError && (modules.data === undefined || !retryableQueryError(modules.error))) {
    return <p className="error" role="alert">{modules.error.message}</p>;
  }

  return (
    <>
      <RefreshWarning error={modules.error} />
      {uninstall.isError && <p className="error" role="alert">{uninstall.error.message}</p>}
      {changePermissions.isError && <p className="error" role="alert">{changePermissions.error.message}</p>}
      {modules.data.length === 0 ? (
        <>
          <EmptyState label="installed modules" />
          {admin && <LinkButton variant="tonal" to="/modules/catalog">Browse catalog</LinkButton>}
        </>
      ) : (
        <div className="module-grid">
          {modules.data.map((m) => {
            const nav = slot([m], "nav", me.data?.role)[0]?.contribution;
            const serviceTabs = slot([m], "service.tab", me.data?.role)
              .map(({ contribution }) => contribution.title).join(", ");
            const summary = entries?.find((entry) => entry.id.toLowerCase() === m.name.toLowerCase())?.summary;
            const title = m.display_name || nav?.title || m.name;
            const issue = m.error || (m.state === "starting" ? "Waiting for Swarm replicas" : "Module is not responding");
            const service = `/services/${encodeURIComponent(m.service)}`;
            return (
              <article className="module-card" key={m.name}>
                <header className="module-card-heading">
                  <span className="module-icon"><Icon name="extension" /></span>
                  <h2>{title}</h2>
                </header>
                {!m.ok && <p className={m.state === "starting" ? "muted" : "error"}>{issue}</p>}
                {summary ? <p>{summary}</p> : serviceTabs && <p>Service tabs: {serviceTabs}</p>}
                {m.pending_permissions.length > 0 && (
                  <p>Required permissions awaiting approval: {m.pending_permissions.map(permissionDescription).join(", ")}</p>
                )}
                {m.approved_permissions.length > 0 && (
                  <p>Approved permissions: {m.approved_permissions.map(permissionDescription).join(", ")}</p>
                )}
                <details className="module-details">
                  <summary><Icon name="chevron_right" size={18} />Module details</summary>
                  <dl>
                    <dt>Module ID</dt>
                    <dd><code>{m.name}</code></dd>
                    {m.version && <>
                      <dt>Installed version</dt>
                      <dd>{m.version}</dd>
                    </>}
                    <dt>Swarm service</dt>
                    <dd><Link to={service}><code>{m.service}</code></Link></dd>
                    <dt>Requested permissions</dt>
                    <dd>{m.requested_permissions.map(permissionDescription).join(", ") || "None"}</dd>
                    {summary && serviceTabs && <>
                      <dt>Service tabs</dt>
                      <dd>{serviceTabs}</dd>
                    </>}
                  </dl>
                </details>
                {(nav || !m.ok || admin) && (
                  <footer className="module-actions">
                    {nav && <LinkButton to={modulePath(m.name, nav.path)}>Open {nav.title}</LinkButton>}
                    {!m.ok && <LinkButton variant="tonal" to={`${service}/logs`}>View service logs</LinkButton>}
                    {admin && m.ok && (m.pending_permissions.length > 0 || m.optional_permissions.length > 0) && (
                      <form
                        key={JSON.stringify([m.required_permissions, m.optional_permissions, m.approved_permissions])}
                        onSubmit={event => {
                          event.preventDefault();
                          const selected = new FormData(event.currentTarget).getAll("optional").map(String);
                          changePermissions.mutate({ name: m.name, permissions: [...m.required_permissions, ...selected] });
                        }}
                      >
                        {m.optional_permissions.length > 0 && (
                          <fieldset disabled={changePermissions.isPending}>
                            <legend>Optional permissions</legend>
                            {m.optional_permissions.map(permission => (
                              <label key={permission}>
                                <input type="checkbox" name="optional" value={permission}
                                  defaultChecked={m.approved_permissions.includes(permission)} />
                                {permissionDescription(permission)}
                              </label>
                            ))}
                          </fieldset>
                        )}
                        <Button type="submit" variant="tonal" disabled={changePermissions.isPending}>
                          {m.pending_permissions.length ? "Approve permissions" : "Save permissions"}
                        </Button>
                      </form>
                    )}
                    {admin && m.approved_permissions.length > 0 && (
                      <Button
                        variant="text"
                        aria-label={`Revoke permissions for ${title}`}
                        disabled={changePermissions.isPending}
                        onClick={async () => {
                          if (await confirm({
                            title: `Revoke permissions for ${title}?`,
                            message: "The module will lose access to its approved permissions.",
                            action: "Revoke",
                            danger: true,
                          })) changePermissions.mutate({ name: m.name });
                        }}
                      >
                        Revoke
                      </Button>
                    )}
                    {admin && (
                      <Button
                        variant="text"
                        aria-label={`Remove ${title}`}
                        disabled={uninstall.isPending}
                        onClick={async () =>
                          (await confirm({
                            title: `Remove ${title}?`,
                            message: "The service will be removed. The image, volumes, settings and secrets stay.",
                            action: "Remove",
                            danger: true,
                          })) && uninstall.mutate(m.name)
                        }
                      >
                        Remove
                      </Button>
                    )}
                  </footer>
                )}
              </article>
            );
          })}
        </div>
      )}
      {admin && <RetainedModuleData />}
    </>
  );
}

export function RetainedModuleData() {
  const { confirm } = useDialogs();
  const client = useQueryClient();
  const retained = useQuery({
    queryKey: ["modules", "retained"],
    queryFn: () => call(api.listRetainedModules()),
  });
  const change = useMutation({
    mutationFn: ({ item, action }: { item: RetainedModule; action: "restore" | "purge" }) =>
      call(api.manageModuleData(item.name, item.service_id, {
        action, confirm: item.service_id, target_id: action === "restore" ? item.target_id : undefined,
      })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["modules"] }),
  });
  if (retained.isError) return <p role="alert">{retained.error.message}</p>;
  if (!retained.data?.length) return null;
  return (
    <section>
      <h2>Retained module data</h2>
      {change.isError && <p className="error" role="alert">{change.error.message}</p>}
      <div className="module-grid">
        {retained.data.map(item => (
          <article className="module-card" key={`${item.name}:${item.service_id}`}>
            <h2>{item.name}</h2>
            <p>Removed service <code>{item.service_id}</code></p>
            <p>{item.catalog ? "Catalog" : "Manual"} installation · {item.digest || "Unverified image"}</p>
            {!item.target_id && <p>{item.digest
              ? "Reinstall the same image and module ID using the original installation method to restore."
              : "Recovery requires a verified image digest."}</p>}
            <footer className="module-actions">
              {item.target_id && (
                <Button variant="tonal" disabled={change.isPending} onClick={async () => {
                  if (await confirm({
                    title: `Restore data for ${item.name}?`,
                    message: `Move settings and secrets to service ${item.target_id}. Existing data cannot be overwritten.`,
                    action: "Restore",
                  })) change.mutate({ item, action: "restore" });
                }}>Restore</Button>
              )}
              <Button variant="text" disabled={change.isPending} onClick={async () => {
                if (await confirm({
                  title: `Delete retained data for ${item.name}?`,
                  message: `Permanently delete settings and secrets for removed service ${item.service_id}. Docker volumes stay intact.`,
                  action: "Delete permanently",
                  danger: true,
                })) change.mutate({ item, action: "purge" });
              }}>Delete data</Button>
            </footer>
          </article>
        ))}
      </div>
    </section>
  );
}
