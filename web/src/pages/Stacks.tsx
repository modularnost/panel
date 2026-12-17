import { useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { Link } from "react-router";
import { api, call, retryableQueryError } from "../api/client";
import { RefreshWarning } from "../components/RefreshWarning";
import { atLeast, useMe } from "../auth";
import { Chip } from "../components/Chip";
import { Icon } from "../components/Icon";
import { ListTools } from "../components/ListTools";
import { Button, LinkButton } from "../components/Button";
import { Table } from "../components/Table";
import { sortRows, useTableSort } from "../components/TableSort";
import { RelativeTime, StackHint, useClock } from "../components/RelativeTime";
import type { Stack } from "../api/generated";

export function Stacks() {
  const me = useMe();
  const [expanded, setExpanded] = useState("");
  const [search, setSearch] = useState("");
  const now = useClock();
  const sort = useTableSort<Stack>({
    name: (s) => s.name, replicas: (s) => s.running,
    deploy: (s) => s.last_deploy_at ? Date.parse(s.last_deploy_at) : undefined,
  });
  const stacks = useQuery({
    queryKey: ["stacks"],
    queryFn: () => call(api.listStacks()),
    select: sort.rows,
    refetchInterval: ({ state: { data } }) => data?.some((row) => row.running < row.desired) ? 3000 : 10_000,
  });

  if (stacks.isPending) return <p>Loading…</p>;
  if (stacks.isError && (stacks.data === undefined || !retryableQueryError(stacks.error))) {
    return <p className="error">{stacks.error.message}</p>;
  }

  const query = search.trim().toLowerCase();
  const rows = stacks.data.filter((stack) => stack.name.toLowerCase().includes(query));

  return (
    <>
      <RefreshWarning error={stacks.error} />
      <header className="toolbar network-heading">
        <h1>Stacks</h1>
        {atLeast(me.data?.role, "admin") && (
          <LinkButton to="/stacks/actions/create">Create stack</LinkButton>
        )}
      </header>
      {stacks.data.length === 0 ? (
        <p className="muted">No stacks.</p>
      ) : (
        <ListTools label="Search stacks" value={search} onChange={setSearch}>
          {search && <Button variant="text" onClick={() => setSearch("")}>Clear filters</Button>}
        </ListTools>
      )}
      {stacks.data.length > 0 && !rows.length && <p role="status">No matching stacks.</p>}
      {rows.length > 0 && (
        <Table className="stacks-table" scrollLabel="Stacks and services">
          <thead>
            <tr>
              {sort.header("name", "Stack")}
              <th scope="col">Control</th>
              {sort.header("replicas", "Replicas")}
              {sort.header("deploy", "Last deploy")}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <Fragment key={s.name}>
              <tr>
                <td>
                  <div className="stack-name">
                    <Button type="button" variant="icon" aria-expanded={expanded === s.name}
                      aria-label={`Services in ${s.name}`}
                      onClick={() => setExpanded(expanded === s.name ? "" : s.name)}>
                      <Icon name="chevron_right" size={18} />
                    </Button>
                    <Link to={`/stacks/${encodeURIComponent(s.name)}`}>{s.name}</Link>
                    <span className="muted" aria-label={`${s.service_count} services`}>({s.service_count})</span>
                  </div>
                </td>
                <td>
                  <StackHint label={s.managed ? "Full" : "Partial"}>
                    {s.managed ? "Admins can edit Compose here." : "Edit Compose outside the panel."}
                  </StackHint>
                </td>
                <td>
                  <Chip tone={s.healthy ? "ok" : "bad"}>
                    {s.running}/{s.desired}
                  </Chip>
                </td>
                <td><RelativeTime value={s.last_deploy_at} now={now} /></td>
              </tr>
              {expanded === s.name && <ExpandedStack name={s.name} now={now} />}
              </Fragment>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}

function ExpandedStack({ name, now }: { name: string; now: number }) {
  const stack = useQuery({
    queryKey: ["stack", name],
    queryFn: () => call(api.getStack(name)),
    refetchInterval: ({ state: { data } }) => data && data.running < data.desired ? 3000 : 10_000,
  });
  if (stack.isPending) return <tr><td colSpan={4} role="status">Loading services…</td></tr>;
  if (stack.isError && (stack.data === undefined || !retryableQueryError(stack.error))) {
    return <tr><td colSpan={4} className="error" role="alert">{stack.error.message}</td></tr>;
  }
  const services = sortRows(stack.data.services, (service) => service.name, false);
  const prefix = `${name}_`;
  return (
    <>
      {stack.error && <tr><td colSpan={4}><RefreshWarning error={stack.error} /></td></tr>}
      {!services.length && <tr><td colSpan={4}>No services.</td></tr>}
      {services.map((service, index) => (
        <tr key={service.id} className={index === services.length - 1 ? "stack-child last" : "stack-child"}>
          <td colSpan={2}>
            <Link title={service.name} to={`/stacks/${encodeURIComponent(name)}/services/${service.id}`}>
              {service.name.startsWith(prefix) && service.name.length > prefix.length
                ? service.name.slice(prefix.length)
                : service.name}
            </Link>
            <div className="muted mono">{service.image}</div>
          </td>
          <td>
            <Chip tone={service.healthy ? "ok" : "bad"}>{service.running}/{service.desired}</Chip>
          </td>
          <td><RelativeTime value={service.swarm_updated_at} now={now} updated /></td>
        </tr>
      ))}
    </>
  );
}
