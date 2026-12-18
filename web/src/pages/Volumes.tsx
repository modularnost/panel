import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { api, call } from "../api/client";
import type { Node, Service, Volume } from "../api/generated";
import { atLeast, useMe } from "../auth";
import { Button } from "../components/Button";
import { Dialog } from "../components/Dialog";
import { ListTools } from "../components/ListTools";
import { Select } from "../components/Select";
import { EmptyTableRow, Table } from "../components/Table";
import { useTableSort } from "../components/TableSort";
import { TextField } from "../components/TextField";

export function volumePath(node: string, name: string) {
  return `/volumes/${encodeURIComponent(node)}/${encodeURIComponent(name)}`;
}

export function filterVolumes(volumes: Volume[], nodeFilter: string, search: string, nodeNames: Map<string, string>, usage = ""): Volume[] {
  const q = search.trim().toLowerCase();
  return volumes.filter((v) => {
    if (nodeFilter && v.node !== nodeFilter) return false;
    if (usage && usage !== (v.services.length ? "attached" : "none")) return false;
    if (!q) return true;
    const host = nodeNames.get(v.node) ?? v.node;
    return [v.name, v.driver, host, ...v.services].some((s) => s.toLowerCase().includes(q));
  });
}

function healthyNodes(nodes: Node[]): Node[] {
  return nodes.filter((n) => n.status === "ready" && n.availability === "active");
}

type VolumesViewProps = {
  volumes: Volume[];
  nodes: Node[];
  services: Service[];
  unavailableNodes: string[];
  admin: boolean;
  loading: boolean;
  error?: string;
  search: string;
  onSearch: (v: string) => void;
  nodeFilter: string;
  onNodeFilter: (v: string) => void;
  createOpen: boolean;
  onOpenCreate: () => void;
  onCloseCreate: () => void;
  createNode: string;
  onCreateNode: (v: string) => void;
  createName: string;
  onCreateName: (v: string) => void;
  creating: boolean;
  createError?: string;
  createdName?: string;
  onCreate: (e: FormEvent) => void;
  usage: string;
  onUsage: (value: string) => void;
  retry: () => void;
  retrying: boolean;
};

export function VolumesView(props: VolumesViewProps) {
  const [params] = useSearchParams();
  const formId = useId();
  const nodeNames = new Map(props.nodes.map((n) => [n.id, n.hostname]));
  const serviceIDs = new Map(props.services.map((s) => [s.name, s.id]));
  const sort = useTableSort<Volume>({
    name: (v) => v.name,
    node: (v) => nodeNames.get(v.node) ?? v.node,
    consumers: (v) => v.services.length,
  });
  const rows = sort.rows(filterVolumes(props.volumes, props.nodeFilter, props.search, nodeNames, props.usage));
  const createChoices = healthyNodes(props.nodes);

  return (
    <>
      <header className="toolbar network-heading">
        <h1>Volumes</h1>
        {props.admin && (
          <Button onClick={props.onOpenCreate} disabled={createChoices.length === 0}>
            Create volume
          </Button>
        )}
      </header>
      {Boolean(props.volumes.length || props.search || props.usage || props.nodeFilter) && <ListTools label="Search volumes" value={props.search} onChange={props.onSearch}>
        <Select variant="compact" aria-label="Node" value={props.nodeFilter} onChange={props.onNodeFilter}>
          <option value="">All nodes</option>
          {props.nodeFilter && !nodeNames.has(props.nodeFilter) && <option value={props.nodeFilter}>Unknown node</option>}
          {props.nodes.map((n) => <option key={n.id} value={n.id}>{n.hostname}</option>)}
        </Select>
        <Select variant="compact" aria-label="Usage" value={props.usage} onChange={props.onUsage}>
          <option value="">All volumes</option>
          <option value="attached">With services</option>
          <option value="none">No services</option>
        </Select>
      </ListTools>}
      {props.createdName && <p role="status">Created volume {props.createdName}.</p>}
      {(props.error || props.unavailableNodes.length > 0) && (
        <p role="alert" className="error">
          {props.error || `Local volumes unavailable on ${props.unavailableNodes.join(", ")}.`}{" "}
          <Button variant="text" disabled={props.retrying} onClick={props.retry}>Retry</Button>
        </p>
      )}
      {(props.loading || rows.length > 0) && ( <div role="status" className={rows.length && !props.loading ? "inventory-count" : "muted"}>
        {props.loading ? "Loading volumes…" : `${rows.length} volume${rows.length === 1 ? "" : "s"} shown`}
      </div>)}
      {(rows.length > 0 || (!props.loading && !props.error && !props.unavailableNodes.length)) && (
        <Table scrollLabel="Volumes" className="inventory-table">
          <thead><tr>
            {sort.header("name", "Volume")}
            {sort.header("node", "Node")}
            {sort.header("consumers", "Used by")}
          </tr></thead>
          <tbody>
            {!rows.length && <EmptyTableRow columns={3}>{props.search || props.usage || props.nodeFilter ? "No matching volumes" : "No volumes yet"}</EmptyTableRow>}
            {rows.map((v) => {
              const host = nodeNames.get(v.node) ?? v.node;
              const path = volumePath(v.node, v.name);
              const to = { pathname: path, search: params.toString() };
              const more = v.services.length - 2;
              return (
                <tr key={path}>
                  <th scope="row">
                    <Link to={to} aria-label={`${v.name} on ${host}`}>{v.name}</Link>
                    <div className="muted">{v.driver}</div>
                  </th>
                  <td>{host}</td>
                  <td>
                    {!v.services.length && <span className="muted" title="No Swarm services">—</span>}
                    {v.services.slice(0, 2).map((name, i) => {
                      const id = serviceIDs.get(name);
                      return (
                        <span key={name}>
                          {i > 0 && ", "}
                          {id ? <Link to={`/services/${id}`}>{name}</Link> : name}
                        </span>
                      );
                    })}
                    {more > 0 && <> <Link to={to} aria-label={`Show ${more} more services using ${v.name} on ${host}`}>+{more}</Link></>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}

      {props.admin && props.createOpen && (
        <Dialog
          headline="Create volume"
          onDismiss={() => {
            if (!props.creating) props.onCloseCreate();
          }}
          actions={
            <>
              <Button type="button" variant="text" disabled={props.creating} onClick={props.onCloseCreate}>
                Cancel
              </Button>
              <Button form={formId} disabled={props.creating || !props.createNode || !props.createName.trim()}>
                {props.creating ? "Creating…" : "Create"}
              </Button>
            </>
          }
        >
          <form id={formId} className="form" onSubmit={props.onCreate}>
            <Select label="Node" value={props.createNode} onChange={props.onCreateNode} disabled={props.creating} required>
              {!props.createNode && <option value="">Select a node</option>}
              {createChoices.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.hostname}
                </option>
              ))}
            </Select>
            <TextField
              label="Name"
              value={props.createName}
              onChange={props.onCreateName}
              pattern="^[a-zA-Z0-9][a-zA-Z0-9_.-]*$"
              supportingText="Local volume on the selected node"
              placeholder="app-data"
              disabled={props.creating}
              mono
              autoFocus
              required
            />
            {props.createError && <p className="error" role="alert">{props.createError}</p>}
          </form>
        </Dialog>
      )}
    </>
  );
}

export function Volumes() {
  const admin = atLeast(useMe().data?.role, "admin");
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const nodeFilter = params.get("node") ?? "";
  const rawUsage = params.get("usage");
  const usage = rawUsage === "attached" || rawUsage === "none" ? rawUsage : "";
  function filter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const [createOpen, setCreateOpen] = useState(false);
  const [createNode, setCreateNode] = useState("");
  const [createName, setCreateName] = useState("");
  const [createdName, setCreatedName] = useState<string>();

  const nodes = useQuery({ queryKey: ["nodes"], queryFn: () => call(api.listNodes()) });
  const services = useQuery({ queryKey: ["services"], queryFn: () => call(api.listServices()) });
  const nodeList = nodes.data ?? [];
  const createChoices = healthyNodes(nodeList);

  const selectedNodes = nodeList.filter((n) => !nodeFilter || n.id === nodeFilter);
  const volumeQueries = useQueries({
    queries: selectedNodes.map((n) => ({
      queryKey: ["volumes", n.id],
      queryFn: ({ signal }) => call(api.listNodeVolumes(n.id, { signal })),
      enabled: n.status === "ready",
    })),
  });

  const volumes: Volume[] = [];
  const unavailableNodes: string[] = [];
  selectedNodes.forEach((n, i) => {
    const q = volumeQueries[i];
    if (n.status !== "ready" || q?.isError) {
      unavailableNodes.push(n.hostname);
    } else if (q?.data) {
      volumes.push(...q.data);
    }
  });

  const selectedCreateNode = createChoices.find((n) => n.id === createNode);
  const loading = nodes.isPending || volumeQueries.some((q, i) => selectedNodes[i].status === "ready" && q.isPending);
  const unknownNode = nodeFilter && nodes.isSuccess && selectedNodes.length === 0;
  const create = useMutation({
    mutationFn: (target: Node) => call(api.createNodeVolume(target.id, createName.trim())),
    onSuccess: async (v, target) => {
      setCreateOpen(false);
      setCreatedName(`${v.name} on ${target.hostname}`);
      setCreateName("");
      await client.invalidateQueries({ queryKey: ["volumes", v.node] });
    },
  });

  return (
    <VolumesView
      volumes={volumes}
      nodes={nodeList}
      services={services.data ?? []}
      unavailableNodes={unavailableNodes}
      admin={admin}
      loading={loading}
      error={nodes.isError ? nodes.error.message : unknownNode ? "Selected node not found. Choose another node." : undefined}
      retrying={nodes.isFetching || volumeQueries.some((q) => q.isFetching)}
      retry={() => {
        void nodes.refetch();
        volumeQueries.forEach((q, i) => {
          if (q.isError && selectedNodes[i].status === "ready") void q.refetch();
        });
      }}
      search={search}
      onSearch={(v) => filter("q", v)}
      nodeFilter={nodeFilter}
      onNodeFilter={(v) => filter("node", v)}
      usage={usage}
      onUsage={(v) => filter("usage", v)}
      createOpen={createOpen}
      onOpenCreate={() => {
        create.reset();
        setCreatedName(undefined);
        setCreateName("");
        setCreateNode(nodeFilter || createChoices[0]?.id || "");
        setCreateOpen(true);
      }}
      onCloseCreate={() => {
        setCreateOpen(false);
        create.reset();
      }}
      createNode={selectedCreateNode?.id ?? ""}
      onCreateNode={setCreateNode}
      createName={createName}
      onCreateName={setCreateName}
      creating={create.isPending}
      createError={create.isError ? create.error.message : undefined}
      createdName={createdName}
      onCreate={(e) => {
        e.preventDefault();
        if (selectedCreateNode) create.mutate(selectedCreateNode);
      }}
    />
  );
}
