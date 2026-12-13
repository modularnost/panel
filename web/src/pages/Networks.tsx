import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { api, call } from "../api/client";
import { Icon } from "../components/Icon";
import { ListTools } from "../components/ListTools";
import type { Network, NetworkEndpoint } from "../api/generated";
import { atLeast, useMe } from "../auth";
import { Button, LinkButton } from "../components/Button";
import { Chip } from "../components/Chip";
import { useDialogs } from "../components/Dialogs";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";
import { Table } from "../components/Table";
import { useTableSort } from "../components/TableSort";
import { TextField } from "../components/TextField";

export const networksKey = ["networks"];

export function useNetworks() {
  return useQuery({ queryKey: networksKey, queryFn: () => call(api.listNetworks()) });
}

function networkKind(n: Network) {
  return n.panel_network ? "Panel" : n.protected ? "System" : "";
}

function stackLink(stack: string) {
  return <Link to={`/stacks/${encodeURIComponent(stack)}`}>{stack}</Link>;
}

export function Networks() {
  const networks = useNetworks();
  const admin = atLeast(useMe().data?.role, "admin");
  const [params, setParams] = useSearchParams();
  const search = params.get("q") ?? "";
  const driver = params.get("driver") ?? "";
  const node = params.get("node") ?? "";
  const system = params.get("system") === "1";
  const [expanded, setExpanded] = useState("");
  function filter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }
  const nodes = useNetworkNodes();
  const inventory = [
    ...(networks.data ?? []).map((network) => ({ ...network, nodeID: "", location: "Swarm" })),
    ...(nodes.data ?? []).flatMap((node) => node.networks.map((network) => ({ ...network, nodeID: node.id, location: node.name }))),
  ];
  const sort = useTableSort<(typeof inventory)[number]>({
    name: (n) => n.name,
    scope: (n) => n.nodeID ? `Local ${n.location}` : "Swarm",
    subnets: (n) => n.subnets[0]?.subnet,
  });
  const query = search.trim().toLowerCase();
  const matching = inventory.filter((n) =>
    (!node || (node === "local" ? !!n.nodeID : node === (n.nodeID || "swarm"))) && (!driver || n.driver === driver) &&
    [n.name, n.stack, n.location, n.nodeID ? "Local" : "Swarm", n.driver, ...n.subnets.map((s) => s.subnet)]
      .some((value) => value?.toLowerCase().includes(query)));
  const visible = matching.filter((n) => networkKind(n) !== "System");
  const rows = sort.rows(system ? matching : visible);
  const hidden = matching.length - visible.length;
  const loading = networks.isPending || nodes.isPending;
  const partial = networks.isError || nodes.isError || nodes.data?.some((n) => !n.available);
  const drivers = new Set(inventory.map((n) => n.driver));
  if (driver) drivers.add(driver);
  return (
    <>
      <header className="toolbar network-heading">
        <h1>Networks</h1>
        {admin && <LinkButton to="/networks/new">Create network</LinkButton>}
      </header>
      <ListTools label="Search networks" value={search} onChange={(v) => filter("q", v)}>
        <Select variant="compact" aria-label="Driver" value={driver} onChange={(v) => filter("driver", v)}>
          <option value="">All drivers</option>
          {[...drivers].sort().map((d) => <option key={d}>{d}</option>)}
        </Select>
        <Select variant="compact" aria-label="Scope" value={node} onChange={(v) => filter("node", v)}>
          <option value="">All scopes</option>
          <option value="swarm">Swarm</option>
          <option value="local">Local</option>
          {node && node !== "swarm" && node !== "local" && !nodes.data?.some((n) => n.id === node) && <option value={node}>{node}</option>}
          {nodes.data?.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </Select>
        <Switch label={`Show system networks (${hidden})`} checked={system} onChange={(v) => filter("system", v ? "1" : "")} />
        {(search || driver || node) && <Button variant="text" onClick={() => setParams(system ? { system: "1" } : {}, { replace: true })}>
          Clear filters
        </Button>}
      </ListTools>
      {loading && <p>Loading…</p>}
      {nodes.isError && <p className="error" role="alert">Could not load the node network inventory. {nodes.error.message}</p>}
      {nodes.data?.some((n) => !n.available) && <p role="status">Local networks unavailable on {nodes.data.filter((n) => !n.available).map((n) => n.name).join(", ")}.</p>}
      {networks.isError && <p className="error" role="alert">{networks.error.message}</p>}
      {rows.length ? (
        <Table className="network-inventory" scrollLabel="Networks">
          <thead><tr>
            {sort.header("name", "Network")}
            {sort.header("scope", "Scope")}
            {sort.header("subnets", "Subnets")}
          </tr></thead>
          <tbody>{rows.map((n) => {
            const path = networkPath(n.id, n.nodeID);
            const open = expanded === path;
            const kind = networkKind(n);
            return (
              <Fragment key={path}>
                <tr>
                  <th scope="row">
                    <div className="network-name">
                      {n.services.length > 0 && (
                        <Button variant="icon" aria-expanded={open} aria-label={`Services in ${n.name} on ${n.location}`}
                          onClick={() => setExpanded(open ? "" : path)}>
                          <Icon name="chevron_right" size={18} />
                        </Button>
                      )}
                      <div>
                        <Link to={{ pathname: path, search: params.toString() }} aria-label={`${n.name} on ${n.location}`}>{n.name}</Link>
                        {n.services.length > 0 && <span className="muted"> ({n.services.length})</span>}
                        <div className="network-driver muted">
                          {n.driver}{kind && <Chip>{kind}</Chip>}
                          {n.stack && <span>Stack {stackLink(n.stack)}</span>}
                        </div>
                      </div>
                    </div>
                  </th>
                  <td>{n.nodeID ? <>Local<div className="muted">{n.location}</div></> : "Swarm"}</td>
                  <td className="mono">{n.subnets.length ? n.subnets.map((s) => <div key={s.subnet}>{s.subnet}</div>) : "—"}</td>
                </tr>
                {open && n.services.map((service, i) => (
                  <tr key={service.id} className={i === n.services.length - 1 ? "stack-child last" : "stack-child"}>
                    <td colSpan={3}>
                      <Link to={`/services/${service.id}/networks`}>{service.name}</Link>
                      {service.stack && service.stack !== n.stack && (
                        <div className="muted">Stack {stackLink(service.stack)}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </Fragment>
            );
          })}</tbody>
        </Table>
      ) : !loading && <p role="status" className="muted">
        {hidden ? "Only system networks match. Turn on Show system networks to see them."
          : partial ? "No matches in the available network data."
          : inventory.length ? "No networks match these filters." : "No networks."}
      </p>}
    </>
  );
}

const networkNodesKey = ["network-nodes"];

function useNetworkNodes(enabled?: boolean) {
  return useQuery({ queryKey: networkNodesKey, queryFn: () => call(api.listNodeNetworks()), ...(enabled === false && { enabled }) });
}

function networkPath(id: string, nodeID = "") {
  return nodeID ? `/networks/node/${nodeID}/${id}` : `/networks/${id}`;
}

function NetworkID({ id }: { id: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <dd className="network-id">
      <code className="mono" title={id}>{status === "manual" || id.length <= 12 ? id : id.slice(0, 12) + "…"}</code>
      <Button variant="icon" aria-label="Copy full network ID" title="Copy full network ID" onClick={async () => {
        try {
          await navigator.clipboard.writeText(id);
          setStatus("copied");
        } catch {
          setStatus("manual");
        }
      }}>
        <Icon name={status === "copied" ? "check" : "content_copy"} size={18} />
      </Button>
      <span className="muted" role="status">{status === "copied" ? "Copied" : status === "manual" ? "Select the full ID to copy it." : ""}</span>
    </dd>
  );
}

function NetworkFlag({ label, enabled }: { label: string; enabled: boolean }) {
  const value = enabled ? "Yes" : "No";
  return (
    <>
      <dt>{label}</dt>
      <dd className="network-flag"><span role="img" aria-label={value} title={value}><Icon name={enabled ? "check" : "remove"} size={18} /></span></dd>
    </>
  );
}

const addressColumns = [
  ["ipv4_address", "IPv4"],
  ["ipv6_address", "IPv6"],
  ["mac_address", "MAC address"],
] as const;

export function NetworkDetail() {
  const { id = "", node = "" } = useParams();
  const [params] = useSearchParams();
  const inventory = { pathname: "/networks", search: params.toString() };
  const nodes = useNetworkNodes(!!node);
  const nodeName = nodes.data?.find((n) => n.id === node)?.name ?? node;
  const admin = atLeast(useMe().data?.role, "admin");
  const client = useQueryClient();
  const navigate = useNavigate();
  const { confirm } = useDialogs();
  const detail = useQuery({ queryKey: [...networksKey, node, id], queryFn: () => call(node ? api.getNodeNetwork(node, id) : api.getNetwork(id)) });
  const remove = useMutation({
    mutationFn: () => call(node ? api.removeNodeNetwork(node, id) : api.removeNetwork(id)),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: node ? networkNodesKey : networksKey, exact: true });
      navigate(inventory);
    },
  });
  const n = detail.data;
  const endpoints: NetworkEndpoint[] = n?.endpoints?.length ? n.endpoints : n?.containers.map((name) => ({ id: name, name })) ?? [];
  const columns = addressColumns.filter(([key]) => endpoints.some((ep) => ep[key]));
  const inUse = !!(n?.services.length || n?.containers.length || endpoints.length);
  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to={inventory}>Networks</Link>
        {n && <><Icon name="chevron_right" size={16} /><span aria-current="page">{n.name}</span></>}
      </nav>
      {detail.isPending && <p>Loading…</p>}
      {detail.isError && <div role="alert" className="error">
        {n && "Network data may be outdated. "}{detail.error.message}
        <Button variant="text" onClick={() => detail.refetch()}>Retry</Button>
      </div>}
      {n && <>
        <header className="network-title">
          <h1>{n.name}</h1>
          {networkKind(n) && <Chip>{networkKind(n)}</Chip>}
        </header>
        <div className="network-summary">
          <section>
            <h2>Network</h2>
            <dl className="facts">
              <dt>Driver</dt><dd>{n.driver}</dd>
              <dt>Scope</dt><dd>{node ? "Local" : "Swarm"}</dd>
              {node && <><dt>Node</dt><dd>{nodeName}</dd></>}
              {n.stack && <><dt>Stack</dt><dd>{stackLink(n.stack)}</dd></>}
              <dt>Network ID</dt><NetworkID key={n.id} id={n.id} />
            </dl>
          </section>
          <section>
            <h2>Addressing</h2>
            <dl className="facts">
              {n.subnets.length ? n.subnets.map((s) => (
                <Fragment key={s.subnet}>
                  <dt>Subnet</dt><dd className="mono">{s.subnet || "—"}</dd>
                  <dt>Gateway</dt><dd className="mono">{s.gateway || "—"}</dd>
                </Fragment>
              )) : <><dt>Subnet</dt><dd>—</dd></>}
            </dl>
          </section>
          <section>
            <h2>Options</h2>
            <dl className="facts">
              <NetworkFlag label="Internal" enabled={n.internal} />
              <NetworkFlag label="Attachable" enabled={n.attachable} />
              <NetworkFlag label="Encrypted" enabled={n.encrypted} />
            </dl>
          </section>
        </div>
        <h2>Services <span className="muted">({n.services.length})</span></h2>
        {n.services.length > 0 ? (
          <Table className="network-services" scrollLabel="Services">
            <thead><tr><th scope="col">Service</th><th scope="col">Stack</th></tr></thead>
            <tbody>
              {n.services.map((service) => (
                <tr key={service.id}>
                  <th scope="row"><Link to={`/services/${service.id}/networks`}>{service.name}</Link></th>
                  <td>{service.stack ? stackLink(service.stack) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : <p className="muted">No service attachments.</p>}
        <h2>Endpoints <span className="muted">({endpoints.length})</span></h2>
        {n.endpoints_partial && <p role="status">Incomplete endpoint list. {n.missing_endpoint_nodes?.length
          ? `Unavailable nodes: ${n.missing_endpoint_nodes.join(", ")}.`
          : "Could not check all nodes."} <Button variant="text" disabled={detail.isFetching} onClick={() => detail.refetch()}>Retry</Button></p>}
        {endpoints.length ? (
          <Table className="network-endpoints" scrollLabel="Endpoints">
            <thead><tr>
              <th scope="col">Endpoint</th>
              {!node && <th className="endpoint-node" scope="col">Node</th>}
              {columns.map(([key, label]) => <th key={key} className={key} scope="col">{label}</th>)}
            </tr></thead>
            <tbody>
              {endpoints.map((endpoint) => (
                <tr key={`${endpoint.node_id}:${endpoint.id}`}>
                  <th scope="row">{endpoint.name || endpoint.id}</th>
                  {!node && <td data-label="Node">{endpoint.node_name || endpoint.node_id || "—"}</td>}
                  {columns.map(([key, label]) => (
                    <td key={key} data-label={label} className="mono">{endpoint[key] || "—"}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
        ) : !n.endpoints_partial && <p className="muted">No endpoints.</p>}
        {admin && !n.protected && !n.stack && <>
          {inUse && <p>Disconnect the attached workloads before removing this network.</p>}
          {n.endpoints_partial && !inUse && <p>Removal requires a complete endpoint list.</p>}
          <Button variant="danger" disabled={remove.isPending || detail.isError || n.endpoints_partial || inUse} onClick={async () => {
            if (await confirm({ title: `Remove ${n.name}?`, message: node ? `This removes the network from ${nodeName}.` : "This removes the network from Swarm.", action: "Remove network", danger: true })) remove.mutate();
          }}>Remove network</Button>
        </>}
        {remove.isError && <p className="error" role="alert">{remove.error.message}</p>}
      </>}
    </>
  );
}

export function NetworkNew() {
  const admin = atLeast(useMe().data?.role, "admin");
  const navigate = useNavigate();
  const client = useQueryClient();
  const nodes = useNetworkNodes();
  const [node, setNode] = useState("");
  const [driver, setDriver] = useState<"bridge" | "macvlan" | "ipvlan">("bridge");
  const [parent, setParent] = useState("");
  const [name, setName] = useState("");
  const [subnet, setSubnet] = useState("");
  const [gateway, setGateway] = useState("");
  const [internal, setInternal] = useState(false);
  const [attachable, setAttachable] = useState(false);
  const [encrypted, setEncrypted] = useState(false);
  const save = useMutation({
    mutationFn: () => {
      const settings = { name: name.trim(), subnet: subnet.trim() || undefined, gateway: gateway.trim() || undefined, internal };
      return call(node ? api.createNodeNetwork(node, { ...settings, driver, parent: driver === "bridge" ? undefined : parent.trim() || undefined })
        : api.createNetwork({ ...settings, attachable, encrypted }));
    },
    onSuccess: async (created) => {
      await client.invalidateQueries({ queryKey: node ? networkNodesKey : networksKey });
      navigate(networkPath(created.id, node));
    },
  });
  if (!admin) return <p>Only admins can create networks.</p>;
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }
  return (
    <>
      <p><Link to="/networks">Networks</Link></p>
      <h1>Create network</h1>
      <form className="form" onSubmit={submit}>
        <Select label="Location" value={node} onChange={setNode}>
          <option value="">Swarm (overlay)</option>
          {nodes.data?.filter((n) => n.available).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </Select>
        {node && <Select label="Driver" value={driver} onChange={(value) => {
          if (value === "bridge" || value === "macvlan" || value === "ipvlan") setDriver(value);
        }}>
          <option value="bridge">bridge</option>
          <option value="macvlan">macvlan</option>
          <option value="ipvlan">ipvlan</option>
        </Select>}
        {node && driver !== "bridge" && <TextField label="Parent interface" value={parent} onChange={setParent} placeholder="eth0" />}
        <TextField label="Name" value={name} onChange={setName} required autoFocus />
        <TextField label="Subnet" value={subnet} onChange={setSubnet} placeholder="10.42.0.0/24" />
        <TextField label="Gateway" value={gateway} onChange={setGateway} placeholder="10.42.0.1" />
        <Switch label="Internal network" checked={internal} onChange={setInternal} />
        {!node && <>
          <Switch label="Allow standalone containers" checked={attachable} onChange={setAttachable} />
          <Switch label="Encrypt overlay traffic" checked={encrypted} onChange={setEncrypted} />
        </>}
        {save.isError && <p className="error" role="alert">{save.error.message}</p>}
        <Button disabled={save.isPending || !name.trim() || (!!node && !nodes.data?.some((n) => n.id === node && n.available))}>Create network</Button>
      </form>
    </>
  );
}
