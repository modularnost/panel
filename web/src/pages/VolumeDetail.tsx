import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { api, call } from "../api/client";
import type { Service, Volume } from "../api/generated";
import { atLeast, useMe } from "../auth";
import { ActivityTime } from "../components/ActivityTime";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { Dialog } from "../components/Dialog";
import { useDialogs } from "../components/Dialogs";
import { Icon } from "../components/Icon";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";
import { Table } from "../components/Table";
import { TextField } from "../components/TextField";

export function deleteBlockReason(volume: Pick<Volume, "services">): string | undefined {
  if (volume.services.length === 0) return undefined;
  return `In use by ${volume.services.join(", ")}`;
}

export function eligibleServices(services: Service[]) {
  return services.filter(s => s.mode !== "global" && s.mode !== "global-job");
}

const access = (readOnly: boolean) => readOnly ? "Read-only" : "Read-write";
const stackLink = (name: string) => <Link to={`/stacks/${encodeURIComponent(name)}`}>{name}</Link>;

export function volumePathError(target: string) {
  if (!target) return;
  if (target.length > 4096) return "Use at most 4096 characters.";
  if (!target.startsWith("/") || target === "/") return "Enter an absolute path below root, such as /data.";
  if (/[\\:\x00\r\n]/.test(target)) return "Remove backslashes, colons or control characters.";
  if (target.endsWith("/") || target.includes("//")) return "Remove repeated or trailing slashes.";
  if (target.split("/").some(part => part === "." || part === "..")) return "Remove . and .. path segments.";
}

function AttachDialog({ volume, hostname, close }: {
  volume: Volume;
  hostname: string;
  close: (service?: string) => void;
}) {
  const client = useQueryClient();
  const id = useId();
  const [serviceID, setServiceID] = useState("");
  const [path, setPath] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [review, setReview] = useState("");
  const services = useQuery({ queryKey: ["services"], queryFn: () => call(api.listServices()) });
  const choices = eligibleServices(services.data ?? []);
  const service = choices.find(s => s.id === serviceID);
  const mounts = useQuery({
    queryKey: ["service-volumes", serviceID],
    queryFn: () => call(api.listServiceVolumes(serviceID)),
    enabled: !!service,
  });
  const target = path.trim();
  const current = mounts.data?.find(m => m.target === target);
  const unchanged = current && current.name === volume.name && current.read_only === readOnly;
  const expected = { name: current?.name ?? "", read_only: current?.read_only ?? false };
  const signature = JSON.stringify([serviceID, target, readOnly, expected]);
  const reviewing = !!current && review === signature;
  const staleReview = !!review && review !== signature;
  const attach = useMutation({
    mutationFn: () => call(api.attachServiceVolume(serviceID, {
      node: volume.node, name: volume.name, target, read_only: readOnly, expected,
    })),
    onError: () => {
      setReview("");
      void mounts.refetch();
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["volumes", volume.node] }),
        client.invalidateQueries({ queryKey: ["service-volumes", serviceID] }),
      ]);
      close(service?.name);
    },
  });
  const busy = attach.isPending;
  const pathError = volumePathError(target);
  const ready = !staleReview && service && !services.isError && mounts.isSuccess && !mounts.isFetching && target && !pathError && !unchanged && !busy;
  return (
    <Dialog headline={reviewing ? "Change mount?" : "Attach to service"} onDismiss={() => { if (!busy) close(); }}
      actions={<>
        <Button type="button" key={reviewing ? "back" : "cancel"} autoFocus={reviewing} variant="text" disabled={busy} onClick={() => reviewing ? setReview("") : close()}>
          {reviewing ? "Back" : "Cancel"}
        </Button>
        <Button key={reviewing ? "apply" : "next"} form={id} disabled={!ready} variant={reviewing ? "danger" : "filled"}>
          {busy ? "Applying…" : reviewing ? "Change mount" : current && !unchanged ? "Review change" : "Attach"}
        </Button>
      </>}>
      <form className="form volume-attach" id={id} onSubmit={e => {
        e.preventDefault();
        if (!ready) return;
        if (current && !reviewing) setReview(signature);
        else attach.mutate();
      }}>
        {services.isPending ? <p role="status">Loading services…</p> : services.isError ?
          <div role="alert">Could not load services. <Button type="button" variant="text" onClick={() => services.refetch()}>Retry</Button></div>
          : choices.length === 0 ? <p>No eligible services. Global services cannot be pinned to a node.</p> : <>
          {reviewing ? <div className="volume-review" role="alert">
            <p><strong>{service?.name}</strong> at <code>{target}</code></p>
            <p><span className="muted">Current volume</span><br />{current.name} ({access(current.read_only)})</p>
            <p><span className="muted">New volume</span><br />{volume.name} ({access(readOnly)})</p>
            {current.name !== volume.name && <p>Data will stay on the original volume.</p>}
          </div> : <>
            <p>Volume <strong>{volume.name}</strong></p>
            <Select label="Service" value={service?.id ?? ""} disabled={busy} required
              onChange={value => { setServiceID(value); attach.reset(); setReview(""); }}>
              <option value="">Choose a service…</option>
              {choices.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <TextField label="Container path" value={path} onChange={value => { setPath(value); attach.reset(); setReview(""); }}
              supportingText="Absolute path inside the container (not /)"
              error={pathError}
              placeholder="/data" disabled={busy} mono required />
            <Switch label="Read-only" checked={readOnly} disabled={busy} onChange={value => { setReadOnly(value); attach.reset(); setReview(""); }} />
            {unchanged && <p role="status">This volume is already mounted here with the same access.</p>}
          </>}
          {staleReview && <div role="alert">Mounts changed. <Button type="button" variant="text" onClick={() => setReview("")}>Check again</Button></div>}
          {service && mounts.isError && <div role="alert">Could not check mounts. <Button type="button" variant="text" onClick={() => mounts.refetch()}>Retry</Button></div>}
          {service && mounts.isFetching && <p role="status">Checking mounts…</p>}
          <p className="volume-note">Swarm will pin the service to {hostname} and may restart its tasks.
            {service?.stack && " Redeploying the stack may overwrite this change."}</p>
          {attach.isError && <p role="alert" className="error">{attach.error.message}</p>}
        </>}
      </form>
    </Dialog>
  );
}

type DetailProps = {
  volume: Volume;
  nodeHostname: string;
  admin: boolean;
  deleting: boolean;
  deleteError?: string;
  onDelete: () => void;
};

export function VolumeDetailView({ volume: v, nodeHostname, admin, deleting, deleteError, onDelete }: DetailProps) {
  const [open, setOpen] = useState(false);
  const [attached, setAttached] = useState("");
  const menu = useId();
  const reason = useId();
  const blocked = deleteBlockReason(v);
  const stack = v.labels?.["com.docker.stack.namespace"];
  const labels = Object.entries(v.labels ?? {}).filter(([key]) => !stack || key !== "com.docker.stack.namespace");
  return <>
    <header className="network-title volume-title">
      <h1>{v.name}</h1>
      {v.panel_volume && <Chip>Panel</Chip>}
      {admin && <>
        <button type="button" className="btn icon" aria-label="Volume actions" popoverTarget={menu}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" />
          </svg>
        </button>
        <div id={menu} className="volume-actions" popover="auto">
          <button type="button" className="btn text" disabled={!!blocked || deleting} aria-describedby={blocked ? reason : undefined} popoverTarget={menu}
            popoverTargetAction="hide" onClick={onDelete}>{deleting ? "Deleting…" : "Delete volume"}</button>
          {blocked && <p id={reason} className="muted">{blocked}. Remove or update those services before deleting.</p>}
        </div>
      </>}
    </header>
    {deleteError && <p role="alert" className="error">{deleteError}</p>}
    <div className="network-summary volume-summary">
      <section>
        <h2>Volume</h2>
        <dl className="facts">
          <dt>Driver</dt><dd>{v.driver}</dd>
          <dt>Node</dt><dd>{nodeHostname}</dd>
          {stack && <><dt>Stack</dt><dd>{stackLink(stack)}</dd></>}
          <dt>Created</dt><dd>{v.created_at ? <ActivityTime value={v.created_at} /> : "—"}</dd>
        </dl>
      </section>
      {labels.length > 0 && <section>
        <h2>Labels</h2>
        <dl className="facts">{labels.map(([key, value]) => <div key={key} className="volume-label">
          <dt>{key}</dt><dd>{value || "—"}</dd>
        </div>)}</dl>
      </section>}
    </div>
    <header className="volume-services">
      <h2>Services <span className="muted">({v.services.length})</span></h2>
      {admin && <Button variant="tonal" onClick={() => { setAttached(""); setOpen(true); }}>Attach to service</Button>}
    </header>
    {attached && <p role="status">Attached to {attached}.</p>}
    {v.mounts?.length ? <Table className="network-services volume-mounts" scrollLabel="Service mounts">
      <thead><tr>{["Service", "Stack", "Container path", "Access"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{v.mounts.map(m => <tr key={JSON.stringify([m.id, m.target])}>
        <th scope="row"><Link to={`/services/${m.id}/volumes`}>{m.service}</Link></th>
        <td data-label="Stack">{m.stack ? stackLink(m.stack) : "—"}</td>
        <td data-label="Container path"><code>{m.target}</code></td>
        <td data-label="Access">{access(m.read_only)}</td>
      </tr>)}</tbody>
    </Table> : <p className="muted">{v.services.length ? v.services.join(", ") : "No Swarm services use this volume."}</p>}
    {admin && open && <AttachDialog volume={v} hostname={nodeHostname} close={name => { setOpen(false); setAttached(name ?? ""); }} />}
  </>;
}

export function VolumeDetail() {
  const { node = "", name = "" } = useParams();
  const admin = atLeast(useMe().data?.role, "admin");
  const client = useQueryClient();
  const navigate = useNavigate();
  const { search } = useLocation();
  const { confirm } = useDialogs();
  const inventory = { pathname: "/volumes", search };
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: () => call(api.listNodes()) });
  const detail = useQuery({
    queryKey: ["volumes", node, name],
    queryFn: () => call(api.getNodeVolume(node, name)),
  });
  const hostname = nodes.data?.find(n => n.id === node)?.hostname ?? node;
  const remove = useMutation({
    mutationFn: () => call(api.removeNodeVolume(node, name)),
    onSuccess: () => {
      navigate(inventory, { replace: true });
      void client.invalidateQueries({ queryKey: ["volumes", node], exact: true });
    },
  });
  return <>
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <Link to={inventory}>Volumes</Link><Icon name="chevron_right" size={16} /><span aria-current="page">{name}</span>
    </nav>
    {detail.isPending && <p role="status">Loading volume…</p>}
    {detail.isError && <div role="alert" className="error">
      {detail.data && "Volume data may be outdated. "}{detail.error.message}
      <Button variant="text" onClick={() => detail.refetch()}>Retry</Button>
    </div>}
    {detail.data && <VolumeDetailView key={JSON.stringify([node,name])} volume={detail.data} nodeHostname={hostname}
      admin={admin && !detail.isError} deleting={remove.isPending} deleteError={remove.error?.message}
      onDelete={async () => {
        if (await confirm({
          title: `Delete ${name}?`,
          message: `Removes local volume ${name} from ${hostname}. Stored data is deleted.`,
          action: "Delete",
          danger: true,
        })) remove.mutate();
      }} />}
  </>;
}
