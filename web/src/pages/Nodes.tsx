import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, call, retryableQueryError } from "../api/client";
import type { Availability, Node } from "../api/generated";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { useDialogs } from "../components/Dialogs";
import { ListTools } from "../components/ListTools";
import { RefreshWarning } from "../components/RefreshWarning";
import { StackHint } from "../components/RelativeTime";
import { ResourceActions } from "../components/ResourceDetail";
import { Select } from "../components/Select";
import { Table } from "../components/Table";
import { formatBytes } from "../format";
import { NodeDialog, PendingServers, type NodeAction } from "./NodeJoin";
import "./Nodes.css";

export function Nodes() {
  const [dialog, setDialog] = useState<NodeAction>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const nodes = useQuery({
    queryKey: ["nodes"],
    queryFn: () => call(api.listNodes()),
    refetchInterval: 5000,
  });
  const open = (action: NodeAction, button: HTMLButtonElement | null) => {
    trigger.current = button;
    setDialog(action);
  };
  const failed = nodes.isError && (!nodes.data || !retryableQueryError(nodes.error));

  return <>
    <header className="toolbar network-heading">
      <h1>Nodes</h1>
      <div className="node-actions resource-row-action">
        <Button onClick={e => open("add", e.currentTarget)}>Add server</Button>
        <ResourceActions label="Join token actions" action="Rotate join token" disabled={false}
          onAction={button => open("rotate", button)}
          secondary={{ label: "Show join command", onAction: button => open("show", button) }} />
      </div>
    </header>
    {nodes.isPending && <p role="status">Loading nodes…</p>}
    {failed ? <p role="alert" className="error">
      Could not load nodes. {nodes.error.message}{" "}
      <Button variant="text" disabled={nodes.isFetching} onClick={() => nodes.refetch()}>Retry</Button>
    </p> : nodes.data && <>
      <RefreshWarning error={nodes.error} />
      <NodeList nodes={nodes.data} />
    </>}
    <PendingServers />
    {dialog && <NodeDialog action={dialog} onClose={() => {
      setDialog(undefined);
      requestAnimationFrame(() => trigger.current?.focus());
    }} />}
  </>;
}

function NodeList({ nodes }: { nodes: Node[] }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const term = search.trim().toLowerCase();
  const rows = nodes.filter(n =>
    [n.hostname, n.address].some(value => value?.toLowerCase().includes(term)) &&
    (!filter || (filter === "status" ? n.status !== "ready" : n.firewall !== "applied"))
  );

  return <>
    {(nodes.length > 5 || search || filter) && <ListTools label="Search nodes or addresses" value={search} onChange={setSearch}>
      <Select variant="compact" aria-label="Filter nodes" value={filter} onChange={setFilter}>
        <option value="">All nodes</option>
        <option value="status">Not ready</option>
        <option value="firewall">Firewall unconfirmed or failed</option>
      </Select>
    </ListTools>}
    {!rows.length ? <p role="status">{nodes.length ? "No matching nodes." : "No nodes found."}</p> :
      <Table scrollLabel="Cluster nodes" className="nodes-table">
        <thead>
          <tr>
            <th>Node</th>
            <th>Role</th>
            <th>Status</th>
            <th>
              <StackHint label="Availability">
                Active accepts new tasks. Pause keeps current tasks only. Drain moves them elsewhere.
              </StackHint>
            </th>
            <th>Capacity</th>
            <th>Address</th>
            <th>{rows.some(n => n.firewall === "unknown")
              ? <StackHint label="Firewall">Unknown means no recent firewall report.</StackHint>
              : "Firewall"}</th>
            <th>Engine</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(n => (
            <tr key={n.id}>
              <th scope="row">{n.hostname}</th>
              <td>{n.role}{n.leader && <div className="muted">Leader</div>}</td>
              <td><Chip tone={n.status === "ready" ? "ok" : "bad"}>{n.status}</Chip></td>
              <td><NodeAvailability node={n} /></td>
              <td className="node-capacity">
                <div>{n.nano_cpus ? `${(n.nano_cpus / 1e9).toLocaleString()} vCPU` : "—"}</div>
                <div>{n.memory_bytes ? `${formatBytes(n.memory_bytes)} RAM` : "—"}</div>
              </td>
              <td className="mono">{n.address || "—"}</td>
              <td>
                {n.firewall === "ipv6_failed" ? <>
                  <Chip tone="bad">IPv6 rules not applied</Chip>
                  <div className="muted node-message">{n.ipv6_error}</div>
                </> : <Chip tone={n.firewall === "applied" ? "ok" : n.firewall === "failed" ? "bad" : ""}>
                  {n.firewall}
                </Chip>}
              </td>
              <td className="muted">{n.engine || "—"}<div>{n.os}</div></td>
            </tr>
          ))}
        </tbody>
      </Table>}
  </>;
}

function NodeAvailability({ node }: { node: Node }) {
  const { confirm } = useDialogs();
  const client = useQueryClient();
  const field = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);
  // Material Select keeps its own choice when the confirmed value hasn't changed.
  const restore = () => setRevision(value => value + 1);
  useEffect(() => {
    if (!revision) return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) field.current?.querySelector("md-outlined-select")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [revision]);
  const save = useMutation({
    mutationFn: (availability: Availability["availability"]) => call(api.setNodeAvailability(node.id, { availability })),
    onSuccess: ({ availability }) => {
      client.setQueryData<Node[]>(["nodes"], current => current?.map(n => n.id === node.id ? { ...n, availability } : n));
    },
    onSettled: () => {
      restore();
      void client.invalidateQueries({ queryKey: ["nodes"] });
    },
  });
  const change = async (value: string) => {
    if (value === "drain" && !(await confirm({
      title: `Drain ${node.hostname}?`,
      message: "Its replicas move to other nodes.",
      action: "Drain",
    }))) {
      restore();
      return;
    }
    save.mutate(value as Availability["availability"]);
  };

  return <div ref={field}>
    <Select key={revision} variant="compact" value={save.isPending ? save.variables : node.availability}
      disabled={save.isPending} onChange={change} aria-label={`Availability of ${node.hostname}`}>
      <option value="active">active</option>
      <option value="pause">pause</option>
      <option value="drain">drain</option>
    </Select>
    {save.isPending && <div role="status">Saving…</div>}
    {save.isError && <div className="error node-message" role="alert">
      Could not update {node.hostname}. {save.error.message}
    </div>}
  </div>;
}
