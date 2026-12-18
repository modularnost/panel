import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, call, retryableQueryError } from "../api/client";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { StackHint } from "../components/RelativeTime";
import { Dialog } from "../components/Dialog";
import { ListTools } from "../components/ListTools";
import { RefreshWarning } from "../components/RefreshWarning";
import { ResourceActions } from "../components/ResourceDetail";
import { Select } from "../components/Select";
import { EmptyTableRow, Table } from "../components/Table";
import { TextField } from "../components/TextField";
import { filterPorts, portRows, validPort, type PortRow } from "./portRows";

type Action = { kind: "allow"; row?: PortRow } | { kind: "revoke"; row: PortRow };

export function Ports() {
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const rawFilter = params.get("filter");
  const filter = rawFilter === "allowed" || rawFilter === "blocked" || rawFilter === "unused" ? rawFilter : "";
  const [action, setAction] = useState<Action>();
  const [status, setStatus] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const ports = useQuery({
    queryKey: ["firewall-ports"],
    queryFn: () => call(api.listFirewallPorts()),
    refetchInterval: 10_000,
  });
  const inventory = useMemo(() => ports.data ? portRows(ports.data) : [], [ports.data]);
  const available = ports.data?.published_available === true;
  const rows = filterPorts(inventory, search, filter, available);

  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setStatus("");
  }

  function show(next: Action, button: HTMLElement | null) {
    trigger.current = button;
    setStatus("");
    setAction(next);
  }

  function dismiss() {
    setAction(undefined);
    requestAnimationFrame(() => {
      const button = trigger.current;
      if (button?.isConnected && !button.matches(":disabled")) button.focus();
      else heading.current?.focus();
    });
  }

  const retry = <Button variant="text" disabled={ports.isFetching} onClick={() => ports.refetch()}>Retry</Button>;
  if (ports.isPending) return <p role="status">Loading ports…</p>;
  if (ports.isError && (!ports.data || !retryableQueryError(ports.error))) {
    return <p className="error" role="alert">{ports.error.message} {retry}</p>;
  }

  return <>
    <header className="toolbar network-heading">
      <h1 ref={heading} tabIndex={-1}>Ports</h1>
      <Button disabled={ports.isError} onClick={e => show({ kind: "allow" }, e.currentTarget)}>Allow port</Button>
    </header>
    <p className="muted port-scope">Public firewall rules apply to every node. Publishing a service port does not grant public access.</p>
    <RefreshWarning error={ports.error} />
    {!available && <p role="alert" className="error">
      Service publications are unavailable. Only firewall rules are shown. {retry}
    </p>}
    {Boolean(inventory.length || search || filter) && <ListTools label="Search ports, services or notes" value={search} onChange={value => update("q", value)}>
      <Select variant="compact" aria-label="Filter ports" value={filter} onChange={value => update("filter", value)}>
        <option value="">All ports</option>
        <option value="allowed">Allowed</option>
        <option value="blocked">Not allowed</option>
        <option value="unused">Without service</option>
      </Select>
    </ListTools>}
    <div role="status" className={status || !rows.length ? "muted" : "inventory-count"}>
      {status && <p>{status}</p>}
      {rows.length ? !status && `${rows.length} port${rows.length === 1 ? "" : "s"} shown` :
        !available && (filter === "unused" || filter === "blocked") ? "This filter requires service publications." :
        null}
    </div>
    {(rows.length > 0 || available || (filter !== "unused" && filter !== "blocked")) && <Table scrollLabel="Ports and firewall rules" className="inventory-table port-list">
      <thead><tr>
        <th scope="col">Port</th><th scope="col">Service</th><th scope="col">Firewall</th>
        <th scope="col">Note</th><th scope="col" aria-label="Actions" />
      </tr></thead>
      <tbody>
        {!rows.length && <EmptyTableRow columns={5}>{search || filter ? "No matching ports" : "No ports yet"}</EmptyTableRow>}
        {rows.map(row => {
          const name = row.port + "/" + row.proto;
          return <tr key={name}>
            <th scope="row">
              <code>{name}</code>
              {row.fixed && <StackHint label={<>
                <Icon name="lock" size={16} />
                <span className="inventory-count">Built-in firewall rule</span>
              </>}>Built-in firewall rule. Cannot be removed.</StackHint>}
            </th>
            <td className="port-services" data-label="Service">
              {!available ? "Unknown" : !row.services.size ? "—" : [...row.services].map(([service, id]) =>
                <Link key={service} to={`/services/${encodeURIComponent(id)}`}>{service}</Link>)}
            </td>
            <td className="port-state">
              <span className={row.allowed ? "chip port-allowed" : "chip"}>{row.allowed ? "Allowed" : "Not allowed"}</span>
            </td>
            <td className="muted port-note" data-label="Note">{row.note}</td>
            <td className="resource-row-action port-action">
              {row.fixed ? null :
                row.allowed ? <ResourceActions label={`Actions for ${name}`} action="Revoke access" disabled={ports.isError}
                  onAction={button => show({ kind: "revoke", row }, button)} /> :
                <Button variant="text" disabled={ports.isError || !["tcp", "udp"].includes(row.proto)}
                  aria-label={`Allow ${name} on all nodes`} onClick={e => show({ kind: "allow", row }, e.currentTarget)}>Allow</Button>}
            </td>
          </tr>;
        })}
      </tbody>
    </Table>}
    {action && <RuleDialog action={action} rows={inventory} available={available} stale={ports.isError}
      onDismiss={dismiss} onSaved={async message => {
        await ports.refetch();
        setStatus(message);
        dismiss();
      }} />}
  </>;
}

function RuleDialog({ action, rows, available, stale, onDismiss, onSaved }: {
  action: Action;
  rows: PortRow[];
  available: boolean;
  stale: boolean;
  onDismiss: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const form = useId();
  const revoke = action.kind === "revoke";
  const [port, setPort] = useState(action.row?.port.toString() ?? "");
  const [proto, setProto] = useState(action.row?.proto ?? "tcp");
  const [note, setNote] = useState("");
  const name = port + "/" + proto;
  const current = rows.find(row => row.port === Number(port) && row.proto === proto);
  const error = stale ? "Refresh the rules before making changes." :
    revoke ? (!current?.allowed || current.fixed ? "This rule can no longer be revoked." : "") :
    current?.allowed ? "This port is already allowed." : "";
  const save = useMutation({
    mutationFn: async () => {
      const rule = { port: Number(port), proto: proto as "tcp" | "udp" };
      if (revoke) await call(api.closeFirewallPort(rule));
      else await call(api.allowFirewallPort({ ...rule, note: note.trim() || undefined }));
    },
    onSuccess: () => onSaved(`${revoke ? "Revoked public access to" : "Allowed public access to"} ${name}.`),
  });
  const busy = save.isPending;
  const invalidNote = [...note.trim()].length > 200;
  const disabled = busy || !validPort(port) || invalidNote || !!error;
  return <Dialog headline={revoke ? `Revoke access to ${name}?` : action.row ? `Allow ${name}?` : "Allow port"}
    dismissible={!busy} onDismiss={onDismiss} actions={<>
      <Button type="button" variant="text" disabled={busy} onClick={onDismiss}>Cancel</Button>
      <Button form={form} variant={revoke ? "danger" : "filled"} disabled={disabled}>
        {busy ? "Saving…" : revoke ? "Revoke access" : "Allow port"}
      </Button>
    </>}>
    <form id={form} className="form resource-form" aria-busy={busy} onSubmit={event => {
      event.preventDefault();
      if (!disabled) save.mutate();
    }}>
      {!action.row && <>
        <TextField label="Port" value={port} onChange={value => { setPort(value); save.reset(); }}
          inputMode="numeric" required autoFocus disabled={busy} placeholder="5432"
          error={port && !validPort(port) ? "Enter a port from 1 to 65535." : undefined} />
        <Select label="Protocol" value={proto} disabled={busy} onChange={value => { setProto(value); save.reset(); }}>
          <option value="tcp">TCP</option>
          <option value="udp">UDP</option>
        </Select>
      </>}
      {!revoke && <TextField label="Note (optional)" value={note} autoFocus={!!action.row} disabled={busy}
        onChange={value => { setNote(value); save.reset(); }} error={invalidNote ? "Use up to 200 characters." : undefined} />}
      <p>{revoke ? "This removes the public firewall rule from every node. Service publications stay unchanged."
        : "This allows traffic from the internet on every node, including for future services using this port and protocol."}</p>
      {!available ? <p role="status">Service publications are unavailable.</p> :
        !!current?.services.size && <p>Published by {[...current.services.keys()].join(", ")}</p>}
      {(error || save.isError) && <p className="error" role="alert">{error || save.error?.message}</p>}
    </form>
  </Dialog>;
}
