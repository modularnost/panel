import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { api, call } from "../api/client";
import { ActivityTime } from "./ActivityTime";
import { ListTools } from "./ListTools";
import { Select } from "./Select";
import { EmptyTableRow, Table } from "./Table";
import { useTableSort } from "./TableSort";

type Resource = {
  id: string;
  name: string;
  created_at: string;
  attachments: { service: string }[];
};

export function resourceRows(resources: Resource[]) {
  return resources.map(resource => ({
    ...resource,
    services: [...new Set(resource.attachments.map(ref => ref.service))].sort((a, b) => a.localeCompare(b)),
  }));
}

export function filterResources(rows: ReturnType<typeof resourceRows>, search: string, usage: string) {
  const q = search.trim().toLowerCase();
  return rows.filter(row => {
    if (usage === "attached" && !row.services.length) return false;
    if (usage === "none" && row.services.length) return false;
    return row.name.toLowerCase().includes(q) || row.services.some(name => name.toLowerCase().includes(q));
  });
}

export function ResourceInventory({ kind, resources, loading, failed }: {
  kind: "Config" | "Secret";
  resources: Resource[];
  loading: boolean;
  failed: boolean;
}) {
  const noun = kind.toLowerCase();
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
  const inventory = useMemo(() => resourceRows(resources), [resources]);
  const services = useQuery({ queryKey: ["services"], queryFn: () => call(api.listServices()), enabled: inventory.some(s => s.services.length > 0) });
  const ids = useMemo(() => new Map(services.data?.map(s => [s.name, s.id])), [services.data]);
  const sort = useTableSort<(typeof inventory)[number]>({
    name: s => s.name,
    usage: s => s.services.length,
    created: s => Date.parse(s.created_at),
  });
  const rows = sort.rows(filterResources(inventory, search, usage));

  return <>
    {Boolean(inventory.length || search || usage) && <ListTools label={`Search ${noun}s or services`} value={search} onChange={value => update("q", value)}>
      <Select variant="compact" aria-label="Usage" value={usage} onChange={value => update("usage", value)}>
        <option value="">All {noun}s</option>
        <option value="attached">In use</option>
        <option value="none">Unused</option>
      </Select>
    </ListTools>}
    {(loading || rows.length > 0) && ( <div role="status" className={rows.length ? "inventory-count" : "muted"}>
      {loading ? `Loading ${noun}s…` : `${rows.length} ${noun}${rows.length === 1 ? "" : "s"} shown`}
    </div>)}
    {(rows.length > 0 || (!loading && !failed)) && <Table scrollLabel={kind + "s"} className="inventory-table resource-list">
      <thead><tr>
        {sort.header("name", kind)}
        {sort.header("usage", "Used by")}
        {sort.header("created", "Created")}
      </tr></thead>
      <tbody>
        {!rows.length && <EmptyTableRow columns={3}>{search || usage ? `No matching ${noun}s` : `No ${noun}s yet`}</EmptyTableRow>}
        {rows.map(resource => {
          const to = { pathname: `/${noun}s/${encodeURIComponent(resource.id)}`, search: params.toString() };
          const more = resource.services.length - 2;
          return <tr key={resource.id}>
            <th scope="row">
              <Link to={to}>{resource.name}</Link>
              <div className="muted resource-date">Created <ActivityTime value={resource.created_at} /></div>
            </th>
            <td>
              {!resource.services.length && <span className="muted" title="No services">—</span>}
              {resource.services.slice(0, 2).map((name, i) => {
                const id = ids.get(name);
                return <span key={name}>{i > 0 && ", "}{id ? <Link to={`/services/${id}`}>{name}</Link> : name}</span>;
              })}
              {more > 0 && <> <Link to={to} aria-label={`Show ${more} more services using ${resource.name}`}>+{more}</Link></>}
            </td>
            <td><ActivityTime value={resource.created_at} /></td>
          </tr>;
        })}
      </tbody>
    </Table>}
  </>;
}


export function ResourceSource({ label, useFile, pending, onChange }: {
  label: string;
  useFile: boolean;
  pending: boolean;
  onChange: (file: boolean) => void;
}) {
  return <div className="segmented" role="radiogroup" aria-label={label}>
    {["Text", "File"].map(source => {
      const file = source === "File";
      return <label key={source} className={useFile === file ? "selected" : undefined}>
        <input type="radio" name="source" value={source} checked={useFile === file} disabled={pending}
          onChange={() => onChange(file)} />
        {source}
      </label>;
    })}
  </div>;
}
