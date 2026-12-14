import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api, call } from "../api/client";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { CopyResourceValue } from "../components/ResourceDetail";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";
import { Table } from "../components/Table";
import { TextField } from "../components/TextField";

type Role = "worker" | "manager";
export type NodeAction = "add" | "rotate" | { pending: string };

export function PendingServers({ onShow }: { onShow: (address: string, button: HTMLButtonElement) => void }) {
  const client = useQueryClient();
  const peers = useQuery({
    queryKey: ["firewall-peers"],
    queryFn: () => call(api.listFirewallPeers()),
    refetchInterval: 10_000,
  });
  const revoke = useMutation({
    mutationFn: (address: string) => call(api.revokeFirewallPeer({ address })),
    onSuccess: () => client.invalidateQueries({ queryKey: ["firewall-peers"] }),
  });

  if (peers.isPending) return <p role="status">Loading pending servers…</p>;
  if (!peers.data?.length && !peers.isError) return null;
  return <>
    <h2>Pending servers</h2>
    {peers.isError && <p role="alert" className="error">
      {peers.data ? "Pending servers may be out of date." : "Could not load pending servers."} {peers.error.message}{" "}
      <Button variant="text" disabled={peers.isFetching} onClick={() => peers.refetch()}>Retry</Button>
    </p>}
    {!!peers.data?.length && <Table scrollLabel="Pending servers">
      <thead><tr><th>Address</th><th>Allowed at</th><th aria-label="Actions" /></tr></thead>
      <tbody>{peers.data.map(p => <tr key={p.address}>
        <th scope="row" className="mono">{p.address}</th>
        <td><time dateTime={p.created_at}>{new Date(p.created_at).toLocaleString()}</time></td>
        <td>
          <Button variant="text" aria-label={`Show command for ${p.address}`}
            disabled={revoke.isPending && revoke.variables === p.address}
            onClick={event => onShow(p.address, event.currentTarget)}>Show command</Button>
          <Button variant="text" aria-label={`Revoke access for ${p.address}`} disabled={revoke.isPending}
            onClick={() => revoke.mutate(p.address)}>Revoke</Button>
          {revoke.isError && revoke.variables === p.address &&
            <div role="alert" className="error">Could not revoke access for {p.address}. {revoke.error.message}</div>}
        </td>
      </tr>)}</tbody>
    </Table>}
  </>;
}

export function NodeDialog({ action, onClose }: { action: NodeAction; onClose: () => void }) {
  const client = useQueryClient();
  const form = useId();
  const [address, setAddress] = useState("");
  const [useFirewall, setUseFirewall] = useState(true);
  const [role, setRole] = useState<Role>("worker");
  const [show, setShow] = useState(false);
  const allow = useMutation({
    mutationFn: (address: string) => call(api.allowFirewallPeer({ address })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["firewall-peers"] });
      setShow(true);
    },
  });
  const rotate = useMutation({
    mutationFn: async () => { await call(api.rotateJoinToken({ role })); },
    gcTime: 0,
  });
  const busy = allow.isPending || rotate.isPending;
  const done = show || rotate.isSuccess;
  const adding = action === "add";
  const needsAddress = adding && useFirewall;
  const pending = typeof action === "object" ? action.pending : undefined;
  const rotating = action === "rotate";
  const headline = rotating ? "Rotate join token" : adding && !show ? "Add server" : "Join command";
  const submit = needsAddress ? "Allow address" : rotating ? `Rotate ${role} token` : "Show command";
  const disabled = busy || (needsAddress && !address.trim());

  return <Dialog headline={pending ? `Join command for ${pending}` : headline} onDismiss={onClose} dismissible={!busy} actions={<>
    <Button variant="text" disabled={busy} onClick={onClose}>{done ? "Done" : "Cancel"}</Button>
    {!done && <Button variant={rotating ? "danger" : "filled"} form={form} disabled={disabled}>
      {busy ? rotating ? "Rotating…" : "Allowing…" : submit}
    </Button>}
  </>}>
    {done ? <div className="node-result">
      {allow.isSuccess && <p role="status">Allowed {allow.variables}. The server will appear in Nodes after it joins.</p>}
      {rotate.isSuccess && <p role="status">The {role} token was rotated. Previous {role} commands no longer work.</p>}
      {show ? <JoinCommand role={role} /> :
        <Button variant="tonal" onClick={() => setShow(true)}>Show new command</Button>}
    </div> : <form id={form} className="form resource-form node-join-form" aria-busy={busy} onSubmit={event => {
      event.preventDefault();
      if (disabled) return;
      if (needsAddress) allow.mutate(address.trim());
      else if (rotating) rotate.mutate();
      else setShow(true);
    }}>
      {adding && <Switch label="Allow IP in panel firewall" checked={useFirewall} disabled={busy}
        onChange={value => {
          allow.reset();
          setUseFirewall(value);
        }} />}
      {adding && !useFirewall && <p>Make sure the server has network access. The panel won’t change firewall rules.</p>}
      {needsAddress &&
        <TextField label="Public IP address" value={address} disabled={busy} required autoFocus
          placeholder="203.0.113.7" error={allow.error?.message} onChange={value => {
            if (allow.isError) allow.reset();
            setAddress(value);
          }} />
      }
      <Select label="Role" value={role} disabled={busy} onChange={value => {
        rotate.reset();
        setRole(value as Role);
      }}>
        <option value="worker">Worker</option>
        <option value="manager">Manager</option>
      </Select>
      {rotating && <p>Rotate the {role} token? Previously copied {role} commands will stop working for new servers.</p>}
      {rotate.isError && <p role="alert" className="error">{rotate.error.message}</p>}
    </form>}
  </Dialog>;
}

function JoinCommand({ role }: { role: Role }) {
  const join = useQuery({
    queryKey: ["join", role],
    gcTime: 0,
    queryFn: () => call(api.getJoin({ role })),
  });
  if (join.isPending) return <p role="status">Loading join command…</p>;
  if (join.isError) return <p role="alert" className="error">
    {join.error.message} <Button variant="text" disabled={join.isFetching} onClick={() => join.refetch()}>Retry</Button>
  </p>;
  if (!join.data.command) return <p role="status">No join command is available.</p>;

  return <>
    <p>Run this command on the new server to join as a {role}.</p>
    <pre className="output join-command">{join.data.command}</pre>
    <CopyResourceValue value={join.data.command} label="Copy join command"
      manualHint="Select the command above to copy it." />
  </>;
}
