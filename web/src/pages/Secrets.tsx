import { ResourceActions, ResourceID } from "../components/ResourceDetail";
import { Icon } from "../components/Icon";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, api, call } from "../api/client";
import type { Secret, SecretAttachment } from "../api/generated";
import { atLeast, useMe } from "../auth";
import { ActivityTime } from "../components/ActivityTime";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { useDialogs } from "../components/Dialogs";
import { Select } from "../components/Select";
import { ListTools } from "../components/ListTools";
import { useTableSort } from "../components/TableSort";
import { Table } from "../components/Table";
import { TextField } from "../components/TextField";
import { attachmentKey, isStandaloneService, resourceJSONBytes, resourceMaxBytes, resourceNamePattern, setResourceReferences } from "../swarmResources";

const secretQuery = { queryKey: ["secrets"], queryFn: () => call(api.listSecrets()) } as const;
const serviceQuery = { queryKey: ["services"], queryFn: () => call(api.listServices()) } as const;
const secretPath = (id: string) => "/secrets/" + encodeURIComponent(id);

function containerPath(target: string): string {
  if (!target) return "—";
  return target.startsWith("/") ? target : "/run/secrets/" + target;
}

export function secretTarget(target: string): string | undefined {
  const name = target.replace(/^\/run\/secrets\//, "");
  return new RegExp(`^${resourceNamePattern}$`).test(name) ? name : undefined;
}

export function Secrets() {
  return atLeast(useMe().data?.role, "admin") ? <SecretManager /> : <Navigate to="/" replace />;
}

export function secretRows(secrets: Secret[]) {
  return secrets.map(secret => ({
    ...secret,
    services: [...new Set(secret.attachments.map(ref => ref.service))].sort((a, b) => a.localeCompare(b)),
  }));
}

export function filterSecrets(rows: ReturnType<typeof secretRows>, search: string, usage: string) {
  const q = search.trim().toLowerCase();
  return rows.filter(row => {
    if (usage === "attached" && !row.services.length) return false;
    if (usage === "none" && row.services.length) return false;
    return row.name.toLowerCase().includes(q) || row.services.some(name => name.toLowerCase().includes(q));
  });
}

function SecretInventory({ secrets, loading, failed }: { secrets: Secret[]; loading: boolean; failed: boolean }) {
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const rawUsage = params.get("usage");
  const usage = rawUsage === "attached" || rawUsage === "none" ? rawUsage : "";
  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const inventory = useMemo(() => secretRows(secrets), [secrets]);
  const services = useQuery({ ...serviceQuery, enabled: inventory.some(s => s.services.length > 0) });
  const ids = useMemo(() => new Map(services.data?.map(s => [s.name, s.id])), [services.data]);
  const sort = useTableSort<(typeof inventory)[number]>({
    name: s => s.name,
    usage: s => s.services.length,
    created: s => Date.parse(s.created_at),
  });
  const rows = sort.rows(filterSecrets(inventory, search, usage));

  return <>
    <ListTools label="Search secrets or services" value={search} onChange={value => update("q", value)}>
      <Select variant="compact" aria-label="Usage" value={usage} onChange={value => update("usage", value)}>
        <option value="">All secrets</option>
        <option value="attached">In use</option>
        <option value="none">Unused</option>
      </Select>
    </ListTools>
    <div role="status" className={rows.length ? "inventory-count" : "muted"}>
      {loading ? "Loading secrets…" : rows.length ? `${rows.length} secret${rows.length === 1 ? "" : "s"} shown`
        : failed ? null : search || usage ? "No secrets match these filters." : "No secrets yet."}
    </div>
    {rows.length > 0 && <Table scrollLabel="Secrets" className="inventory-table secret-list">
      <thead><tr>
        {sort.header("name", "Secret")}
        {sort.header("usage", "Used by")}
        {sort.header("created", "Created")}
      </tr></thead>
      <tbody>{rows.map(secret => {
        const to = { pathname: secretPath(secret.id), search: params.toString() };
        const more = secret.services.length - 2;
        return <tr key={secret.id}>
          <th scope="row">
            <Link to={to}>{secret.name}</Link>
            <div className="muted secret-date">Created <ActivityTime value={secret.created_at} /></div>
          </th>
          <td>
            {!secret.services.length && <span className="muted" title="No services">—</span>}
            {secret.services.slice(0, 2).map((name, i) => {
              const id = ids.get(name);
              return <span key={name}>{i > 0 && ", "}{id ? <Link to={`/services/${id}`}>{name}</Link> : name}</span>;
            })}
            {more > 0 && <> <Link to={to} aria-label={`Show ${more} more services using ${secret.name}`}>+{more}</Link></>}
          </td>
          <td><ActivityTime value={secret.created_at} /></td>
        </tr>;
      })}</tbody>
    </Table>}
  </>;
}

function SecretManager() {
  const { id } = useParams();
  const { search } = useLocation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const secrets = useQuery(secretQuery);
  const rows = secrets.data ?? [];
  const current = rows.find(secret => secret.id === id);
  const [creating, setCreating] = useState(false);

  return <>
    {id ? <nav className="breadcrumbs" aria-label="Breadcrumb">
      <Link to={{ pathname: "/secrets", search }}>Secrets</Link>
      {current && <><Icon name="chevron_right" size={16} /><span aria-current="page">{current.name}</span></>}
    </nav> : (
      <header className="toolbar network-heading">
        <h1>Secrets</h1>
        <Button onClick={() => setCreating(true)}>Create secret</Button>
      </header>
    )}
    {secrets.isError && <div className="error" role="alert">
      {secrets.data && "Secret data may be outdated. "}{secrets.error.message}{" "}
      <Button variant="text" disabled={secrets.isFetching} onClick={() => secrets.refetch()}>Retry</Button>
    </div>}
    {id ? <>
      {secrets.isPending && <p role="status">Loading secrets…</p>}
      {current ? <SecretDetail key={current.id} secret={current} secrets={rows} stale={secrets.isError} /> :
        secrets.isSuccess && <p>Secret not found.</p>}
    </> : <SecretInventory secrets={rows} loading={secrets.isPending} failed={secrets.isError} />}
    {creating && <CreateSecret onClose={() => setCreating(false)} onCreated={async secretID => {
      setCreating(false);
      await client.invalidateQueries({ queryKey: secretQuery.queryKey });
      navigate({ pathname: secretPath(secretID), search });
    }} />}
  </>;
}

export function secretInputError(size: number, file: boolean) {
  if (!size) return file ? "Choose a non-empty file." : "Enter a secret value.";
  if (size > resourceMaxBytes) return file ? "Choose a file up to 500 KiB." : "Shorten the value to 500 KiB or less.";
}

function CreateSecret({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => Promise<void> }) {
  const formID = useId();
  const [name, setName] = useState("");
  const [useFile, setUseFile] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [fileName, setFileName] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const form = event.currentTarget;
    // Keep secret content out of React state, query keys and mutation caches.
    const text = form.elements.namedItem("value") as HTMLElement & { value: string };
    const upload = form.elements.namedItem("file") as HTMLInputElement;
    const file = useFile ? upload.files?.[0] : undefined;
    const value = new TextEncoder().encode(useFile ? "" : text.value);
    const issue = secretInputError(file?.size ?? value.length, useFile);
    if (issue) {
      setError(issue);
      return;
    }
    text.value = "";
    upload.value = "";
    setFileName("");
    setPending(true);
    setError("");
    try {
      const bytes = file ? new Uint8Array(await file.arrayBuffer()) : value;
      const result = await call(api.createSecret({ name: name.trim(), data: resourceJSONBytes(bytes) }));
      await onCreated(result.id);
    } catch (error) {
      const reason = error instanceof ApiError && error.status === 409
        ? "That name is taken. Choose another name." : "Could not create the secret.";
      setError(reason + (useFile ? " Select the file again." : " Enter the value again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog headline="Create secret" onDismiss={onClose} dismissible={!pending} actions={<>
      <Button type="button" variant="text" disabled={pending} onClick={onClose}>Cancel</Button>
      <Button form={formID} disabled={pending || !name.trim()}>{pending ? "Creating…" : "Create"}</Button>
    </>}>
      <form id={formID} className="form secret-form" autoComplete="off" onSubmit={create} aria-busy={pending}>
        <TextField label="Name" value={name} onChange={value => { setName(value); setError(""); }}
          pattern={resourceNamePattern} placeholder="api-key-v2" required autoFocus disabled={pending} />
        <div className="segmented" role="radiogroup" aria-label="Secret source">
          {["Text", "File"].map(source => {
            const file = source === "File";
            return <label key={source} className={useFile === file ? "selected" : undefined}>
              <input type="radio" name="source" value={source} checked={useFile === file} disabled={pending}
                onChange={() => { setUseFile(file); setError(""); }} />
              {source}
            </label>;
          })}
        </div>
        <div hidden={useFile}>
          <md-outlined-text-field label="Value" name="value" type="password" autocomplete="new-password"
            disabled={pending || useFile} onInput={() => setError("")}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.closest("form")?.requestSubmit();
              }
            }} />
        </div>
        <div hidden={!useFile}>
          <label className="secret-file">
            <input name="file" type="file" disabled={pending || !useFile} aria-label="Choose file"
              onChange={event => { setFileName(event.target.files?.[0]?.name ?? ""); setError(""); }} />
            <span>Choose file</span>
            <span className="muted">{fileName || "No file selected"}</span>
          </label>
        </div>
        <p className="muted">Up to 500 KiB. You can’t view the value after creation.</p>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Dialog>
  );
}

function SecretDetail({ secret, secrets, stale }: { secret: Secret; secrets: Secret[]; stale: boolean }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { confirm } = useDialogs();
  const { search } = useLocation();
  const [creatingReplacement, setCreatingReplacement] = useState(false);
  const services = useQuery(serviceQuery);
  const servicesByName = new Map(services.data?.map((svc) => [svc.name, svc]));
  const standalone = services.data?.filter(isStandaloneService) ?? [];
  const [attaching, setAttaching] = useState(false);
  const [attachError, setAttachError] = useState("");
  const attachForm = useId();
  const [service, setService] = useState("");
  const [target, setTarget] = useState("");
  const [rotation, setRotation] = useState<Set<string>>();
  const [replacement, setReplacement] = useState("");
  const [status, setStatus] = useState<{ text: string; error?: boolean }>();
  const mutateSecret = useMutation({
    mutationFn: ({ run }: { run: () => Promise<string>; onError?: (message: string) => void }) => run(),
    onMutate: () => setStatus(undefined),
    onSuccess: (text) => setStatus({ text }),
    onError: (error, { onError }) => {
      const message = error instanceof Error ? error.message : "Could not update the secret.";
      if (onError) onError(message);
      else setStatus({ text: message, error: true });
    },
    onSettled: () => client.invalidateQueries({ queryKey: secretQuery.queryKey }),
  });
  const pending = mutateSecret.isPending;
  const labels = Object.entries(secret.labels ?? {});
  const editable = secret.attachments.filter((ref) => isStandaloneService(servicesByName.get(ref.service)) && secretTarget(ref.target));
  const selected = editable.filter((ref) => rotation?.has(attachmentKey(ref)));
  const replacements = !rotation ? [] : secrets.filter((candidate) => candidate.id !== secret.id).sort((a, b) => a.name.localeCompare(b.name));

  async function attach(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = secretTarget(target);
    if (unavailable || targetError || !name || !isStandaloneService(servicesByName.get(service))) return;
    setAttachError("");
    await change(async () => {
      const [fresh, currentServices] = await Promise.all([call(api.listSecrets()), call(api.listServices())]);
      const current = currentServices.find((svc) => svc.name === service);
      if (!current || current.stack) throw new Error("Choose a service outside a stack.");
      if (fresh.some((candidate) => candidate.attachments.some((ref) => ref.service === service && secretTarget(ref.target) === name))) {
        throw new Error("This service already has a secret at that target. Use rotation to replace it.");
      }
      await call(api.setServiceSecret(current.id, { target: name, resource: secret.id, expected: "" }));
      setAttaching(false);
      return `Attached to ${service}.`;
    }, setAttachError);
  }

  function change(run: () => Promise<string>, onError?: (message: string) => void) {
    return mutateSecret.mutateAsync({ run, onError }).catch(() => undefined);
  }

  function setReferences(refs: SecretAttachment[], replacement?: string) {
    return setResourceReferences(refs, {
      id: secret.id, replacement,
      listResources: () => call(api.listSecrets()),
      listServices: () => call(api.listServices()),
      update: (serviceID, target, resource, expected) => call(api.setServiceSecret(serviceID, { target, resource, expected })),
      mapTarget: secretTarget,
      messages: { unavailable: "The replacement secret is no longer available.", replaced: "Rotated", detached: "Secret detached." },
    });
  }

  const unavailable = pending || stale || !services.isSuccess;
  const count = new Set(secret.attachments.map(ref => ref.service)).size;
  const canRotate = !!replacement && replacements.some(s => s.id === replacement) && selected.length > 0;
  const filename = secretTarget(target);
  const knownConflict = filename && service && secrets.some(s => s.attachments.some(
    ref => ref.service === service && secretTarget(ref.target) === filename,
  ));
  const targetError = knownConflict ? "This path already has a secret. Rotate it to change the value."
    : target && !filename ? "Use up to 63 letters, digits, dots, underscores or hyphens. Start with a letter or digit." : undefined;

  async function remove() {
    if (await confirm({
      title: `Delete ${secret.name}?`,
      message: "The value will be permanently deleted. Stacks that reference this secret may fail to redeploy.",
      action: "Delete", danger: true,
    })) {
      void change(async () => {
        await call(api.removeSecret(secret.id));
        navigate({ pathname: "/secrets", search }, { replace: true });
        return "Secret deleted.";
      });
    }
  }

  return <>
    <header className="network-title resource-title">
      <h1>{secret.name}</h1>
      <ResourceActions label="Secret actions" action="Delete secret" onAction={remove}
        disabled={pending || stale || count > 0}
        description={count ? "Remove or replace every attachment before deleting this secret."
          : undefined} />
    </header>
    <div className="network-summary resource-summary">
      <section>
        <h2>Secret</h2>
        <dl className="facts">
          <dt>Created</dt><dd><ActivityTime value={secret.created_at} /></dd>
          <dt>Secret ID</dt><ResourceID id={secret.id} resource="secret" />
        </dl>
      </section>
      {labels.length > 0 && <section>
        <h2>Labels</h2>
        <dl className="facts">{labels.map(([key, value]) => <div key={key} className="resource-label">
          <dt>{key}</dt><dd>{value || "—"}</dd>
        </div>)}</dl>
      </section>}
    </div>

    <header className="resource-services">
      <h2>Services <span className="muted">({count})</span></h2>
      <div className="actions">
        {editable.length > 0 && <Button variant="outlined" disabled={unavailable} onClick={() => {
          setReplacement("");
          setRotation(new Set());
        }}>Rotate secret</Button>}
        <Button variant="tonal" disabled={unavailable || !standalone.length}
          aria-describedby={services.isSuccess && !standalone.length ? "secret-eligibility" : undefined}
          onClick={() => {
            setService("");
            setTarget(secret.name);
            setAttachError("");
            setAttaching(true);
          }}>Attach to service</Button>
      </div>
    </header>
    {services.isPending && <p role="status">Loading services…</p>}
    {services.isError && <p className="error" role="alert">Could not load services.{" "}
      <Button variant="text" disabled={services.isFetching} onClick={() => services.refetch()}>Retry</Button>
    </p>}
    {pending && !attaching && !rotation && <p role="status">Updating secret…</p>}
    {status && <p className={status.error ? "error" : undefined} role={status.error ? "alert" : "status"}>{status.text}</p>}
    {!count && standalone.length > 0 && <p className="muted">No services use this secret.</p>}
    {services.isSuccess && !standalone.length && <p className="muted" id="secret-eligibility">
      No standalone services available. To use this secret in a stack, update Compose and redeploy.
    </p>}
    {count > 0 && <Table scrollLabel="Secret attachments" className="network-services resource-mounts secret-attachments">
      <thead><tr>
        <th scope="col">Service</th><th scope="col">Stack</th><th scope="col">Container path</th>
        <th scope="col" aria-label="Actions" />
      </tr></thead>
      <tbody>{secret.attachments.map(ref => {
        const svc = servicesByName.get(ref.service);
        const path = containerPath(ref.target);
        return <tr key={attachmentKey(ref)}>
          <th scope="row">{svc ? <Link to={`/services/${svc.id}`}>{ref.service}</Link> : ref.service}</th>
          <td data-label="Stack">{svc?.stack
            ? <Link to={`/stacks/${encodeURIComponent(svc.stack)}`}>{svc.stack}</Link> : "—"}</td>
          <td data-label="Container path"><code>{path}</code></td>
          <td className="secret-row-action">
            {svc && !svc.stack && secretTarget(ref.target) && <ResourceActions
              label={`Actions for ${ref.service} at ${path}`} action="Detach" disabled={unavailable}
              onAction={async () => {
                if (await confirm({
                  title: `Detach from ${ref.service}?`, action: "Detach", danger: true,
                  message: `Removes ${path} from the service. Swarm may restart its tasks.`,
                })) void change(() => setReferences([ref]));
              }} />}
          </td>
        </tr>;
      })}</tbody>
    </Table>}
    {standalone.length > 0 && secret.attachments.some(ref => servicesByName.get(ref.service)?.stack) &&
      <p className="muted">For stack services, edit the secret reference in Compose and redeploy.</p>}
    {secret.attachments.some(ref => isStandaloneService(servicesByName.get(ref.service)) && !secretTarget(ref.target)) &&
      <p className="muted">Change custom target paths in the service configuration.</p>}

    {attaching && <Dialog headline="Attach to service" dismissible={!pending} onDismiss={() => setAttaching(false)} actions={<>
      <Button type="button" variant="text" disabled={pending} onClick={() => setAttaching(false)}>Cancel</Button>
      <Button form={attachForm} disabled={unavailable || !isStandaloneService(servicesByName.get(service)) || !filename || !!targetError}>
        {pending ? "Attaching…" : "Attach"}
      </Button>
    </>}>
      <form id={attachForm} className="form secret-form" onSubmit={attach}>
        <p>Secret <strong>{secret.name}</strong></p>
        <Select label="Standalone service" value={service} onChange={value => { setService(value); setAttachError(""); }} disabled={pending} required>
          <option value="">Choose a service…</option>
          {standalone.map(svc => <option key={svc.id} value={svc.name}>{svc.name}</option>)}
        </Select>
        <TextField label="Target filename" value={target} onChange={value => { setTarget(value); setAttachError(""); }}
          error={targetError} supportingText={filename ? containerPath(filename) : "Mounted under /run/secrets"}
          required disabled={pending} mono />
        <p className="muted">Swarm may restart service tasks.</p>
        {attachError && <p className="error" role="alert">{attachError}</p>}
      </form>
    </Dialog>}

    {rotation && creatingReplacement && <CreateSecret onClose={() => setCreatingReplacement(false)}
      onCreated={async id => {
        await client.invalidateQueries({ queryKey: secretQuery.queryKey });
        setReplacement(id);
        setCreatingReplacement(false);
      }} />}
    {rotation && !creatingReplacement && <Dialog headline="Rotate secret" dismissible={!pending} onDismiss={() => setRotation(undefined)} actions={<>
      <Button variant="text" disabled={pending} onClick={() => setRotation(undefined)}>Cancel</Button>
      <Button disabled={!canRotate || unavailable} onClick={async () => {
        await change(() => setReferences(selected, replacement));
        setRotation(undefined);
      }}>{pending ? "Rotating…" : `Rotate (${selected.length})`}</Button>
    </>}>
      <div className="form secret-form">
        <p>Current secret <strong>{secret.name}</strong></p>
        {replacements.length > 0 && <Select label="Replacement secret" value={replacement} onChange={setReplacement} disabled={pending} required>
          <option value="">Choose a secret…</option>
          {replacements.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
        </Select>}
        {!pending && <Button variant="text" onClick={() => setCreatingReplacement(true)}>Create a replacement secret</Button>}
        <fieldset className="secret-choices" disabled={pending}>
          <legend>Standalone attachments ({selected.length} of {editable.length})</legend>
          {editable.map(ref => {
            const key = attachmentKey(ref);
            return <label key={key}>
              <input type="checkbox" checked={rotation.has(key)} onChange={event => {
                const next = new Set(rotation);
                if (event.target.checked) next.add(key);
                else next.delete(key);
                setRotation(next);
              }} />
              <span>{ref.service}<code>{containerPath(ref.target)}</code></span>
            </label>;
          })}
        </fieldset>
        <p className="muted">Swarm may restart the selected services. Their target filenames stay the same.</p>
        {pending && <p role="status">Updating attachments…</p>}
      </div>
    </Dialog>}
  </>;
}
