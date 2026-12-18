import { EmptyState } from "../components/EmptyState";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { api, call, retryableQueryError } from "../api/client";
import type { Deploy, NodeUsage, Service } from "../api/generated";
import { atLeast, useMe } from "../auth";
import { ActivityTime } from "../components/ActivityTime";
import { LinkButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Chip } from "../components/Chip";
import { RefreshWarning } from "../components/RefreshWarning";
import { formatBytes, memoryUse } from "../format";

const overviewLimit = 5;

function lowCapacity(total?: number, available?: number) {
  return total !== undefined && total > 0 && available !== undefined && available / total < 0.1;
}

function nodeIssues(node: NodeUsage): string[] {
  if (node.status !== "ready") return [`Swarm status: ${node.status || "unknown"}`];
  const issues: string[] = [];
  if (node.memory_available !== undefined && lowCapacity(node.memory_total, node.memory_available)) issues.push(`${formatBytes(node.memory_available)} RAM available`);
  if (node.disk_available !== undefined && lowCapacity(node.disk_total, node.disk_available)) issues.push(`${formatBytes(node.disk_available)} free on Docker disk`);
  return issues;
}

function needsAttention(service: Service) {
  return !service.completed && service.running < service.desired;
}

function serviceOrder(a: Service, b: Service) {
  return Number(needsAttention(b)) - Number(needsAttention(a)) || a.name.localeCompare(b.name);
}

function Workloads({ services }: { services: Service[] }) {
  const groups = new Map<string, Service[]>();
  for (const service of [...services].sort(serviceOrder)) {
    const stack = service.stack || "";
    const group = groups.get(stack);
    if (group) group.push(service);
    else groups.set(stack, [service]);
  }
  const ordered = [...groups].sort(([nameA, a], [nameB, b]) =>
    Number(needsAttention(b[0])) - Number(needsAttention(a[0])) || nameA.localeCompare(nameB));
  if (!ordered.length) return <EmptyState label="services" />;
  return (
    <ul className="dashboard-list dashboard-workloads">
      {ordered.map(([stack, group]) => (
        <li key={stack}>
          <div className="dashboard-workload-heading">
            <h3>{stack ? <Link to={`/stacks/${encodeURIComponent(stack)}`}>{stack}</Link> : "Standalone services"}</h3>
          </div>
          <ul className="dashboard-list">
            {group.map((s) => (
              <li key={s.id} className="dashboard-service-row">
                <Link className="dashboard-service-link" to={`/services/${s.id}`}>
                  <span>{s.name}</span>
                  <Chip tone={needsAttention(s) ? "bad" : s.completed || s.desired ? "ok" : ""}>
                    <Icon name={needsAttention(s) ? "error" : s.completed || s.desired ? "check_circle" : "pause_circle"} size={18} />
                    {s.completed ? "Completed" : s.desired || s.running ? `${s.running} / ${s.desired} replicas` : "Scaled to zero"}
                  </Chip>
                </Link>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function NodeMetrics({ node, showDisk, linkToNodes }: { node: NodeUsage; showDisk: boolean; linkToNodes: boolean }) {
  const { cpu_percent: cpu, memory_total: memory, memory_available: available, disk_total: disk, disk_available: free } = node;
  const ramUsed = memory && available !== undefined ? memory - available : undefined;
  const diskUsed = disk && free !== undefined ? disk - free : undefined;
  const status = node.status !== "ready" ? node.status || "Unknown" : node.availability !== "active" ? node.availability : undefined;
  const label = node.name || node.id;
  return (
    <li>
      <h3>
        {linkToNodes ? <Link to="/nodes">{label}</Link> : label}
        {status && <span className="muted" data-critical={node.status !== "ready" || undefined}>{status}</span>}
      </h3>
      <dl>
        <Usage label="CPU" value={cpu} max={100} />
        <Usage label="RAM" bytes value={ramUsed} max={memory} critical={lowCapacity(memory, available)} />
        {showDisk && <Usage label="Docker disk" bytes value={diskUsed} max={disk} critical={lowCapacity(disk, free)} />}
      </dl>
    </li>
  );
}

function Usage({ label, bytes, value, max, critical }: {
  label: string;
  bytes?: boolean;
  value?: number;
  max?: number;
  critical?: boolean;
}) {
  if (value === undefined || max === undefined || max <= 0) {
    return <div><dt>{label}</dt><dd className="muted">Unavailable</dd></div>;
  }
  const used = Math.max(0, Math.min(100, 100 * value / max));
  return (
    <div data-metric={label} data-critical={critical || undefined}>
      <dt>{label}</dt>
      <dd>
        {bytes && <span className="muted">{memoryUse(value, max)} used</span>}
        <strong>{used > 0 && used < 1 ? "<1" : Math.round(used)}%</strong>
      </dd>
      <dd className="usage-track" aria-hidden="true"><span style={{ width: used + "%" }} /></dd>
    </div>
  );
}

function DeployTarget({ deploy, services }: { deploy: Deploy; services: Service[] }) {
  const service = services.find((s) => s.name === deploy.service);
  if (service) return <Link to={`/services/${service.id}/deploys`}>{service.name}</Link>;
  if (!deploy.service && deploy.stack && services.some((s) => s.stack === deploy.stack)) {
    return <Link to={`/stacks/${encodeURIComponent(deploy.stack)}`}>{deploy.stack}</Link>;
  }
  return <>{deploy.service || deploy.stack}</>;
}

export function Dashboard() {
  const me = useMe();
  const services = useQuery({
    queryKey: ["services"],
    queryFn: () => call(api.listServices()),
    refetchInterval: ({ state: { data } }) => data?.some(needsAttention) ? 3000 : 10_000,
  });
  const deploys = useQuery({
    queryKey: ["deploys", "overview"],
    queryFn: () => call(api.listDeploys({ limit: overviewLimit })),
    refetchInterval: 10_000,
  });
  const nodes = useQuery({
    queryKey: ["node-usage"],
    queryFn: () => call(api.listNodeUsage()),
    refetchInterval: 15_000,
  });

  const serviceRows = services.isError && !retryableQueryError(services.error) ? undefined : services.data;
  const deployRows = deploys.isError && !retryableQueryError(deploys.error) ? undefined : deploys.data;
  const nodeRows = nodes.isError && !retryableQueryError(nodes.error) ? undefined : nodes.data;
  const affectedServices = (serviceRows ?? []).filter(needsAttention)
    .sort((a, b) => Number(a.running > 0) - Number(b.running > 0) || a.name.localeCompare(b.name));
  const orderedNodes = (nodeRows ?? []).map((node) => ({ node, issues: nodeIssues(node) }))
    .sort((a, b) => Number(!a.issues.length) - Number(!b.issues.length) || a.node.name.localeCompare(b.node.name));
  const affectedNodes = orderedNodes.filter(({ issues }) => issues.length > 0);
  const isAdmin = atLeast(me.data?.role, "admin");
  const activeNodes = orderedNodes.filter(({ node }) => node.status === "ready" && node.availability === "active").length;
  const showDisk = orderedNodes.some(({ node }) => node.disk_total !== undefined && node.disk_total > 0 && node.disk_available !== undefined);
  const attention = affectedServices.length + affectedNodes.length;
  const unavailable = [
    services.isError && "services",
    nodes.isError && "nodes",
    deploys.isError && "deploys",
  ].filter(Boolean);
  const failedDeploys = (deployRows ?? []).filter((d) => d.status === "failed");
  const pendingDeploys = (deployRows ?? []).filter((d) => d.status === "pending");

  return (
    <div className="dashboard">
      <h1>Overview</h1>
      {unavailable.length > 0 && (
        <p role="status" className="dashboard-attention">Could not refresh {unavailable.join(", ")}. Overview may be incomplete.</p>
      )}
      {(attention > 0 || pendingDeploys.length > 0 || failedDeploys.length > 0) && (
        <section className="dashboard-panel dashboard-summary" data-attention={attention + failedDeploys.length > 0 || undefined} aria-labelledby="overview-attention">
          <h2 id="overview-attention">{attention > 0 ? `Needs attention (${attention})` : failedDeploys.length ? "Recent deploy failures" : "Pending deploys"}</h2>
          <ul className="dashboard-list">
            {affectedServices.slice(0, overviewLimit).map((s) => (
              <li key={s.id}>
                <div><Link to={`/services/${s.id}`}>{s.name}</Link><div className="dashboard-attention">{s.running} of {s.desired} replicas running</div></div>
                <LinkButton variant="text" to={`/services/${s.id}/logs`} aria-label={`Logs for ${s.name}`}>Logs</LinkButton>
              </li>
            ))}
            {affectedNodes.map(({ node, issues }) => <li key={node.id}><strong>{node.name || node.id}</strong><span className="dashboard-attention">{issues.join(" · ")}</span></li>)}
            {failedDeploys.length > 0 && (
              <li><LinkButton variant="text" to="/deploys">Recent deploys failed ({failedDeploys.length} of {deployRows?.length})</LinkButton></li>
            )}
            {pendingDeploys.map((d) => <li key={d.id}><DeployTarget deploy={d} services={serviceRows ?? []} /><Chip>Pending deploy</Chip></li>)}
          </ul>
          {affectedServices.length > overviewLimit && <p><LinkButton variant="text" to="/services">View all services ({affectedServices.length - overviewLimit} more affected)</LinkButton></p>}
        </section>
      )}
      <section className="dashboard-panel dashboard-capacity" aria-labelledby="overview-nodes">
        <div className="dashboard-panel-heading">
          <h2 id="overview-nodes">Nodes</h2>
          {activeNodes < orderedNodes.length && <span className="muted">{activeNodes} of {orderedNodes.length} active</span>}
          {isAdmin && <LinkButton variant="text" to="/nodes">All nodes</LinkButton>}
        </div>
        <RefreshWarning error={nodeRows ? nodes.error : null} />
        {nodes.isPending && <p role="status">Loading nodes…</p>}
        {!nodeRows && nodes.isError && <p className="error" role="alert">{nodes.error.message}</p>}
        {nodeRows?.length === 0 && <EmptyState label="nodes" />}
        {orderedNodes.length > 0 && (
          <ul className="dashboard-nodes">
            {orderedNodes.map(({ node }) => <NodeMetrics key={node.id} node={node} showDisk={showDisk} linkToNodes={isAdmin} />)}
          </ul>
        )}
      </section>
      <div className="dashboard-panels">
        <section className="dashboard-panel" aria-labelledby="overview-workloads">
          <div className="dashboard-panel-heading">
            <h2 id="overview-workloads">Workloads</h2>
            <div className="dashboard-panel-actions">
              {isAdmin && <LinkButton variant="tonal" to="/stacks/actions/create"><Icon name="add" size={18} />Deploy stack</LinkButton>}
              <LinkButton variant="text" to="/services">All services</LinkButton>
            </div>
          </div>
          <RefreshWarning error={serviceRows ? services.error : null} />
          {services.isPending && <p role="status">Loading services…</p>}
          {!serviceRows && services.isError && <p className="error" role="alert">{services.error.message}</p>}
          {serviceRows && <Workloads services={serviceRows} />}
        </section>
        <section className="dashboard-panel" aria-labelledby="overview-deploys">
          <div className="dashboard-panel-heading"><h2 id="overview-deploys">Recent deploys</h2><LinkButton variant="text" to="/deploys">All deploys</LinkButton></div>
          <RefreshWarning error={deployRows ? deploys.error : null} />
          {deploys.isPending && <p role="status">Loading deploys…</p>}
          {!deployRows && deploys.isError && <p className="error" role="alert">{deploys.error.message}</p>}
          {deployRows?.length === 0 && <EmptyState label="deploys" />}
          {!!deployRows?.length && <ul className="dashboard-list">
            {deployRows.map((d) => <li key={d.id}>
              <div><DeployTarget deploy={d} services={serviceRows ?? []} /><div className="muted"><ActivityTime value={d.started_at} /></div></div>
              <Chip tone={d.status === "failed" ? "bad" : d.status === "success" ? "ok" : ""}>{d.status}</Chip>
            </li>)}
          </ul>}
        </section>
      </div>
    </div>
  );
}
