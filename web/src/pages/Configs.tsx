import { CopyResourceValue, ResourceActions, ResourceID } from "../components/ResourceDetail";
import { Icon } from "../components/Icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import { ApiError, api, call } from "../api/client";
import type { ConfigAttachment, Service } from "../api/generated";
import { atLeast, useMe } from "../auth";
import { ActivityTime } from "../components/ActivityTime";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { useDialogs } from "../components/Dialogs";
import { Select } from "../components/Select";
import { ResourceInventory, ResourceSource } from "../components/ResourceInventory";
import { EmptyTableRow, Table } from "../components/Table";
import { TextField } from "../components/TextField";
import { configTarget, readConfigData } from "../configData";
import { attachmentKey, isStandaloneService, resourceJSONBytes, resourceMaxBytes, resourceNamePattern, setResourceReferences } from "../swarmResources";

const configQuery = { queryKey: ["configs"], queryFn: () => call(api.listConfigs()) } as const;
const serviceQuery = { queryKey: ["services"], queryFn: () => call(api.listServices()) } as const;
const configPath = (id: string) => "/configs/" + encodeURIComponent(id);

export function Configs() {
  const { id } = useParams();
  if (!atLeast(useMe().data?.role, "admin")) return <Navigate to="/" replace />;
  return id ? <ConfigDetails key={id} id={id} /> : <ConfigList />;
}

function ConfigList() {
  const configs = useQuery(configQuery);
  const navigate = useNavigate();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const { search } = useLocation();
  function close() {
    setTrigger(null);
    requestAnimationFrame(() => trigger?.focus());
  }

  return (
    <>
      <header className="toolbar network-heading">
        <h1>Configs</h1>
        <Button onClick={event => setTrigger(event.currentTarget)}>Create config</Button>
      </header>
      {configs.isError && <div className="error" role="alert">
        {configs.data && "Config data may be outdated. "}{configs.error.message}{" "}
        <Button variant="text" disabled={configs.isFetching} onClick={() => configs.refetch()}>Retry</Button>
      </div>}
      <ResourceInventory kind="Config" resources={configs.data ?? []} loading={configs.isPending} failed={configs.isError} />
      {trigger && <CreateConfig onClose={close} onCreated={config => navigate({ pathname: configPath(config.id), search })} />}
    </>
  );
}

function formatBytes(size: number) {
  return size === 1 ? "1 byte" : `${size.toLocaleString("en-US")} bytes`;
}

type CreatedConfig = { id: string; name: string };

function CreateConfig({ source, onClose, onCreated }: {
  source?: { name: string; text?: string };
  onClose: () => void;
  onCreated: (config: CreatedConfig) => void;
}) {
  const client = useQueryClient();
  const form = useId();
  const [name, setName] = useState("");
  const [text, setText] = useState(source?.text ?? "");
  const [file, setFile] = useState<File>();
  const [useFile, setUseFile] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const size = useFile ? file?.size ?? 0 : new TextEncoder().encode(text).length;
  const create = useMutation({
    mutationFn: async () => {
      const data = useFile && file ? new Uint8Array(await file.arrayBuffer()) : new TextEncoder().encode(text);
      const { id } = await call(api.createConfig({ name, data: resourceJSONBytes(data) }));
      return { id, name };
    },
    onSuccess: async (config) => {
      await client.invalidateQueries({ queryKey: configQuery.queryKey });
      onClose();
      onCreated(config);
    },
  });

  const canCreate = name.trim() && size > 0 && size <= resourceMaxBytes && !create.isPending;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canCreate) create.mutate();
  }

  return (
    <Dialog headline={source ? `Create a replacement for ${source.name}` : "Create config"} onDismiss={onClose} dismissible={!create.isPending}
      actions={<>
        <Button type="button" variant="text" disabled={create.isPending} onClick={onClose}>Cancel</Button>
        <Button form={form} disabled={!canCreate}>
          {create.isPending ? "Creating…" : "Create config"}
        </Button>
      </>}>
      <form id={form} className="form resource-form" aria-busy={create.isPending} onSubmit={submit}>
        <TextField label="Name" name="name" value={name} onChange={value => { setName(value); create.reset(); }} pattern={resourceNamePattern}
          placeholder={source ? "app-config-v2" : "app-config-v1"}
          supportingText={source ? "Use a new name for this version." : undefined} required autoFocus disabled={create.isPending} />
        <ResourceSource label="Config source" useFile={useFile} pending={create.isPending}
          onChange={next => { setUseFile(next); create.reset(); }} />
        {useFile ? <div>
          <label className="resource-file">
            <input ref={upload} type="file" aria-label="Choose file" disabled={create.isPending}
              onChange={event => { setFile(event.target.files?.[0]); event.target.value = ""; create.reset(); }} />
            <span>Choose file</span>
            <span className="muted">{file?.name ?? "No file selected"}</span>
          </label>
          {file && <Button type="button" variant="text" disabled={create.isPending} onClick={() => {
            setFile(undefined);
            create.reset();
            upload.current?.focus();
          }}>Remove file</Button>}
        </div> : <TextField label="Contents" name="contents" type="textarea" rows={8} value={text}
          onChange={value => { setText(value); create.reset(); }} spellCheck={false} mono disabled={create.isPending} />}
        <p className="muted">{formatBytes(size)} / 500 KiB</p>
        {useFile && file && !size && <p className="error" role="alert">Choose a non-empty file.</p>}
        {size > resourceMaxBytes && <p className="error" role="alert">{useFile ? "Choose a smaller file." : "Shorten the contents."}</p>}
        {create.isError && <p className="error" role="alert">{create.error.message}</p>}
      </form>
    </Dialog>
  );
}

function ConfigDetails({ id }: { id: string }) {
  const { search } = useLocation();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { confirm } = useDialogs();
  const detail = useQuery({
    queryKey: [...configQuery.queryKey, id],
    queryFn: async () => {
      const config = await call(api.inspectConfig(id));
      return { ...config, contents: readConfigData(config.data) };
    },
  });
  const trigger = useRef<HTMLButtonElement | null>(null);
  const services = useQuery(serviceQuery);
  const knownServices = new Map(services.data?.map((service) => [service.name, service]));
  const standalone = services.data?.filter(isStandaloneService) ?? [];
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedConfig>();
  const [attachOpen, setAttachOpen] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [selection, setSelection] = useState<Set<string>>();
  const [status, setStatus] = useState("");
  const config = detail.data;
  const editable = config?.attachments.filter((ref) => configTarget(ref.target) && isStandaloneService(knownServices.get(ref.service))) ?? [];
  const inventory = useQuery({ ...configQuery, enabled: !!selection });
  const replacements = useMemo(() => (inventory.data ?? []).filter(row => row.id !== id)
    .sort((a, b) => a.name.localeCompare(b.name)), [inventory.data, id]);
  const labels = Object.entries(config?.labels ?? {});
  const count = new Set(config?.attachments.map(ref => ref.service)).size;
  const selected = editable.filter((ref) => selection?.has(attachmentKey(ref)));
  const change = useMutation({
    mutationFn: (action: () => Promise<string>) => action(),
    onMutate: () => setStatus(""),
    onSuccess: setStatus,
    onSettled: () => client.invalidateQueries({ queryKey: configQuery.queryKey }),
  });

  const busy = change.isPending;
  const unavailable = busy || detail.isError || !services.isSuccess;

  function closeDialog() {
    setCreating(false);
    setAttachOpen(false);
    setSelection(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  function openReplacement(next = "") {
    change.reset();
    setStatus("");
    setReplacement(next);
    setSelection(new Set(editable.map(attachmentKey)));
  }

  function setReferences(refs: ConfigAttachment[], replacement?: string) {
    return setResourceReferences(refs, {
      id, replacement,
      listResources: () => call(api.listConfigs()),
      listServices: () => call(api.listServices()),
      update: (serviceID, target, resource, expected) => call(api.setServiceConfig(serviceID, { target, resource, expected })),
      messages: { unavailable: "The replacement is no longer available.", replaced: "Replaced", detached: "Config detached." },
    });
  }

  function download() {
    if (!config) return;
    const url = URL.createObjectURL(new Blob([config.contents.bytes], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = config.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to={{ pathname: "/configs", search }}>Configs</Link>
        {config && <><Icon name="chevron_right" size={16} /><span aria-current="page">{config.name}</span></>}
      </nav>
      {detail.isPending && <p role="status">Loading config…</p>}
      {detail.isError && <p className="error" role="alert">
        {detail.error instanceof ApiError && detail.error.status === 404 ? "Config not found." : detail.error.message}
        {" "}<Button variant="text" disabled={detail.isFetching} onClick={() => detail.refetch()}>Retry</Button>
      </p>}
      {config && <>
        <header className="network-title resource-title config-title">
          <h1>{config.name}</h1>
          <Button disabled={busy || detail.isError} onClick={event => {
            trigger.current = event.currentTarget;
            setCreating(true);
          }}>Create replacement</Button>
          <ResourceActions label="Config actions" action="Delete config"
            disabled={busy || detail.isError || count > 0}
            description={count ? "Remove or replace every attachment before deleting this config." : undefined}
            onAction={async () => {
              if (await confirm({
                title: `Delete ${config.name}?`,
                message: "The config will be permanently deleted. Stacks that reference it may fail to redeploy.",
                action: "Delete", danger: true,
              })) change.mutate(async () => {
                await call(api.removeConfig(id));
                navigate({ pathname: "/configs", search }, { replace: true });
                return "Config deleted.";
              });
            }} />
        </header>
        {created && <p role="status">Created <Link to={{ pathname: configPath(created.id), search }}>{created.name}</Link>.</p>}
        <div className="network-summary resource-summary">
          <section>
            <h2>Config</h2>
            <dl className="facts">
              <dt>Created</dt><dd><ActivityTime value={config.created_at} /></dd>
              <dt>Config ID</dt><ResourceID id={id} resource="config" />
              <dt>Size</dt><dd>{formatBytes(config.contents.bytes.length)}</dd>
            </dl>
          </section>
          {labels.length > 0 && <section>
            <h2>Labels</h2>
            <dl className="facts">{labels.map(([key, value]) => <div key={key} className="resource-label">
              <dt>{key}</dt><dd>{value || "—"}</dd>
            </div>)}</dl>
          </section>}
        </div>

        <section className="config-contents">
          <header className="resource-services">
            <h2>Contents</h2>
            <div className="actions">
              {config.contents.text !== undefined && <CopyResourceValue value={config.contents.text}
                label="Copy config contents" manualHint="Select the contents to copy them." />}
              <Button variant="icon" title="Download config" aria-label="Download config" onClick={download}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
                </svg>
              </Button>
            </div>
          </header>
          {config.contents.text === undefined
            ? <p className="muted">Binary config. Download the file to view its contents.</p>
            : <pre className="config-content" role="region" aria-label="Config contents" tabIndex={0}>{config.contents.text}</pre>}
        </section>

        <header className="resource-services">
          <h2>Services <span className="muted">({count})</span></h2>
          <div className="actions">
            {editable.length > 0 && <Button variant="outlined" disabled={unavailable}
              onClick={event => {
                trigger.current = event.currentTarget;
                openReplacement();
              }}>Replace on services</Button>}
            <Button variant="tonal" disabled={unavailable || !standalone.length}
              title={services.isSuccess && !standalone.length ? "No standalone services available" : undefined}
              onClick={event => {
                trigger.current = event.currentTarget;
                change.reset();
                setStatus("");
                setAttachOpen(true);
              }}>Attach to service</Button>
          </div>
        </header>
        {services.isPending && <p role="status">Loading services…</p>}
        {services.isError && <p className="error" role="alert">Could not load services.{" "}
          <Button variant="text" disabled={services.isFetching} onClick={() => services.refetch()}>Retry</Button>
        </p>}
        {status && <p role="status">{status}</p>}
        {!selection && change.isError && <p className="error" role="alert">{change.error.message}</p>}
        {!selection && busy && <p role="status">Updating config…</p>}
        {config.attachments.some(ref => knownServices.get(ref.service)?.stack) &&
          <p className="muted">For services in a stack, update the config in Compose and redeploy.</p>}
        <Table scrollLabel="Config attachments" className="network-services resource-mounts resource-attachments">
          <thead><tr>
            <th scope="col">Service</th><th scope="col">Stack</th><th scope="col">Container path</th>
            <th scope="col" aria-label="Actions" />
          </tr></thead>
          <tbody>
            {!count && <EmptyTableRow columns={4}>No service attachments</EmptyTableRow>}
            {config.attachments.map(ref => {
              const svc = knownServices.get(ref.service);
              return <tr key={attachmentKey(ref)}>
                <th scope="row">{svc ? <Link to={`/services/${svc.id}`}>{ref.service}</Link> : ref.service}</th>
                <td data-label="Stack">{svc?.stack
                  ? <Link to={`/stacks/${encodeURIComponent(svc.stack)}`}>{svc.stack}</Link> : svc ? "Standalone" : "—"}</td>
                <td data-label="Container path"><code>{ref.target || "—"}</code></td>
                <td className="resource-row-action">
                  {isStandaloneService(svc) && configTarget(ref.target) && <ResourceActions
                    label={`Actions for ${ref.service} at ${ref.target}`} action="Detach" disabled={unavailable}
                    onAction={async () => {
                      if (await confirm({
                        title: `Detach from ${ref.service}?`, action: "Detach", danger: true,
                        message: `Removes ${ref.target} from the service. Swarm may restart its tasks.`,
                      })) change.mutate(() => setReferences([ref]));
                    }} />}
                </td>
              </tr>;
            })}
          </tbody>
        </Table>

        {creating && <CreateConfig source={{ name: config.name, text: config.contents.text }}
          onClose={closeDialog} onCreated={(next) => {
            setCreated(next);
            if (editable.length) openReplacement(next.id);
          }} />}
        {attachOpen && <AttachConfig id={id} services={standalone} onClose={closeDialog} onAttached={setStatus} />}
        {selection && <Dialog headline="Replace config on services" onDismiss={closeDialog} dismissible={!busy} actions={<>
          <Button type="button" variant="text" disabled={busy} onClick={closeDialog}>Cancel</Button>
          <Button type="button" disabled={unavailable || !inventory.isSuccess || !selected.length ||
            !replacements.some(row => row.id === replacement)}
            onClick={() => change.mutate(() => setReferences(selected, replacement), { onSuccess: closeDialog })}>
            {busy ? "Replacing…" : `Replace (${selected.length})`}
          </Button>
        </>}>
          <div className="form resource-form">
            <p>Current config <strong>{config.name}</strong></p>
            {inventory.isPending && <p role="status">Loading configs…</p>}
            {inventory.isError && <p className="error" role="alert">Could not load configs.{" "}
              <Button variant="text" disabled={busy || inventory.isFetching} onClick={() => inventory.refetch()}>Retry</Button>
            </p>}
            {inventory.isSuccess && !replacements.length && <p>No other configs available. Create a replacement first.</p>}
            {replacements.length > 0 && <Select label="Replacement config" value={replacement}
              onChange={setReplacement} disabled={busy} required>
              <option value="">Choose a config…</option>
              {replacements.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
            </Select>}
            <fieldset className="resource-choices" disabled={busy}>
              <legend>Standalone attachments ({selected.length} of {editable.length})</legend>
              {editable.map(ref => {
                const key = attachmentKey(ref);
                return <label key={key}>
                  <input type="checkbox" checked={selection.has(key)} onChange={event => {
                    const next = new Set(selection);
                    if (event.target.checked) next.add(key);
                    else next.delete(key);
                    setSelection(next);
                  }} />
                  <span>{ref.service}<code>{ref.target}</code></span>
                </label>;
              })}
            </fieldset>
            <p className="muted">Swarm may restart the selected services. Their container paths stay the same.</p>
            {busy && <p role="status">Updating attachments…</p>}
            {change.isError && <p className="error" role="alert">{change.error.message}</p>}
            {(services.isError || detail.isError) && <p role="alert">Close this dialog and refresh the config before retrying.</p>}
          </div>
        </Dialog>}
      </>}
    </>
  );
}

function AttachConfig({ id, services, onClose, onAttached }: {
  id: string;
  services: Service[];
  onClose: () => void;
  onAttached: (status: string) => void;
}) {
  const client = useQueryClient();
  const form = useId();
  const [serviceID, setServiceID] = useState("");
  const [target, setTarget] = useState("");
  const attach = useMutation({
    mutationFn: async () => {
      const [rows, currentServices] = await Promise.all([configQuery.queryFn(), serviceQuery.queryFn()]);
      const service = currentServices.find((row) => row.id === serviceID);
      if (!service || service.stack) throw new Error("Choose a service outside a stack.");
      if (rows.some((row) => row.attachments.some((ref) => ref.service === service.name && ref.target === target))) {
        throw new Error("This service already has a config at that path. Use replacement to change it.");
      }
      await call(api.setServiceConfig(service.id, { target, resource: id, expected: "" }));
      return `Attached to ${service.name}.`;
    },
    onSuccess: async (status) => {
      await client.invalidateQueries({ queryKey: configQuery.queryKey });
      onAttached(status);
      onClose();
    },
  });
  const canAttach = services.some((service) => service.id === serviceID) && configTarget(target) && !attach.isPending;

  return (
    <Dialog headline="Attach config" dismissible={!attach.isPending} onDismiss={onClose} actions={<>
      <Button type="button" variant="text" disabled={attach.isPending} onClick={onClose}>Cancel</Button>
      <Button form={form} disabled={!canAttach}>{attach.isPending ? "Attaching…" : "Attach config"}</Button>
    </>}>
      <form id={form} className="form resource-form" aria-busy={attach.isPending} onSubmit={(event) => {
        event.preventDefault();
        if (canAttach) attach.mutate();
      }}>
        <Select label="Standalone service" value={serviceID} onChange={setServiceID} required disabled={attach.isPending}>
          <option value="">Choose a service…</option>
          {services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
        </Select>
        <TextField label="Container path" name="target" value={target} onChange={setTarget} placeholder="/etc/app/app.conf"
          supportingText="Swarm may restart service tasks."
          error={target && !configTarget(target) ? "Enter an absolute file path like /etc/app/app.conf." : undefined}
          required mono disabled={attach.isPending} />
        {attach.isError && <p className="error" role="alert">{attach.error.message}</p>}
      </form>
    </Dialog>
  );
}
