import type { FirewallPorts } from "../api/generated";

export type PortRow = {
  port: number;
  proto: string;
  allowed: boolean;
  fixed: boolean;
  note: string;
  services: Map<string, string>;
};

export function portRows(data: FirewallPorts) {
  const rows = new Map<string, PortRow>();
  function row(port: number, proto: string) {
    const key = port + "/" + proto;
    let item = rows.get(key);
    if (!item) {
      item = { port, proto, allowed: false, fixed: false, note: "", services: new Map() };
      rows.set(key, item);
    }
    return item;
  }
  for (const rule of data.allowed) {
    const item = row(rule.port, rule.proto);
    item.allowed = true;
    item.fixed ||= rule.fixed;
    item.note ||= rule.note;
  }
  for (const p of data.published) row(p.port, p.proto).services.set(p.service, p.service_id);
  return [...rows.values()].sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
}

export function filterPorts(rows: PortRow[], search: string, filter: string, available: boolean) {
  const term = search.trim().toLowerCase();
  return rows.filter(row => {
    if (filter === "allowed" && !row.allowed) return false;
    if (filter === "blocked" && row.allowed) return false;
    if (filter === "unused" && (!available || row.services.size)) return false;
    return !term || [row.port + "/" + row.proto, row.note, ...row.services.keys()]
      .some(value => value.toLowerCase().includes(term));
  });
}

export function validPort(value: string) {
  return /^[0-9]{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
}
