import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Button, LinkButton } from "../components/Button";
import { api, call, retryableQueryError } from "../api/client";
import { RefreshWarning } from "../components/RefreshWarning";
import { useMe } from "../auth";
import { modulePath, slot, useModules } from "../modules";
import { Chip } from "../components/Chip";
import { Table } from "../components/Table";
import { useTableSort } from "../components/TableSort";
import { RelativeTime, useClock } from "../components/RelativeTime";
import { Select } from "../components/Select";
import { ListTools } from "../components/ListTools";
import type { Service } from "../api/generated";

export function Services() {
  const now = useClock();
  const [search, setSearch] = useState("");
  const [stack, setStack] = useState("");
  const [health, setHealth] = useState("");
  const me = useMe();
  const sort = useTableSort<Service>({
    name: (s) => s.name, stack: (s) => s.stack, replicas: (s) => s.running,
    updated: (s) => s.swarm_updated_at ? Date.parse(s.swarm_updated_at) : undefined,
  });
  const services = useQuery({
    queryKey: ["services"],
    queryFn: () => call(api.listServices()),
    select: sort.rows,
    refetchInterval: ({ state: { data } }) => data?.some((row) => row.running < row.desired) ? 3000 : 10_000,
  });

  const modules = useModules();
  const actions = slot(modules.data, "services.action", me.data?.role);

  if (services.isPending) return <p>Loading…</p>;
  if (services.isError && (services.data === undefined || !retryableQueryError(services.error))) {
    return <p className="error">{services.error.message}</p>;
  }

  const query = search.trim().toLowerCase();
  const stacks = [...new Set(services.data.map((s) => s.stack || "").filter(Boolean))].sort();
  const rows = services.data.filter((s) =>
    (!stack || s.stack === stack) &&
    (!health || s.healthy === (health === "healthy")) &&
    [s.name, s.stack, s.image].some((value) => value?.toLowerCase().includes(query))
  );

  return (
    <>
      <RefreshWarning error={services.error} />
      <header className="toolbar network-heading">
        <h1>Services</h1>
        {actions.length > 0 && (
          <div className="actions">
            {actions.map(({ module, contribution: c }) => (
              <LinkButton key={module + c.path} variant="tonal" to={modulePath(module, c.path)}>
                {c.title}
              </LinkButton>
            ))}
          </div>
        )}
      </header>
      {services.data.length === 0 ? <p className="muted">No services.</p> : (
        <ListTools label="Search services" value={search} onChange={setSearch}>
          <Select variant="compact" aria-label="Stack" value={stack} onChange={setStack}>
            <option value="">All stacks</option>
            {stack && !stacks.includes(stack) && <option value={stack}>{stack}</option>}
            {stacks.map((name) => <option key={name}>{name}</option>)}
          </Select>
          <Select variant="compact" aria-label="Health" value={health} onChange={setHealth}>
            <option value="">Any health</option>
            <option value="healthy">Healthy</option>
            <option value="unhealthy">Unhealthy</option>
          </Select>
          {(search || stack || health) && (
            <Button variant="text" onClick={() => { setSearch(""); setStack(""); setHealth(""); }}>
              Clear filters
            </Button>
          )}
        </ListTools>
      )}
      {services.data.length > 0 && !rows.length && <p role="status">No matching services.</p>}
      {rows.length > 0 && (
        <Table className="services-table" scrollLabel="Services">
          <thead>
            <tr>
              {sort.header("name", "Service")}
              {sort.header("replicas", "Replicas")}
              {sort.header("stack", "Stack")}
              {sort.header("updated", "Updated")}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <td>
                  <Link to={`/services/${s.id}`}>{s.name}</Link>
                  <div className="mono muted">{s.image}</div>
                </td>
                <td>
                  <Chip tone={s.healthy ? "ok" : "bad"}>
                    {s.running}/{s.desired}
                  </Chip>
                  <div className="muted">{s.mode}</div>
                </td>
                <td>{s.stack ? <Link to={`/stacks/${encodeURIComponent(s.stack)}`}>{s.stack}</Link> : "—"}</td>
                <td><RelativeTime value={s.swarm_updated_at} now={now} /></td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
