import { formatBytes } from "../format";
import { modulePath, validModulePagePath } from "../modules";

export type Block = { type: string } & Record<string, unknown>;
export type Point = [number, number];

// formatValue is how the panel shows a number a module sent raw. A string is
// shown as it is: the module may have a better word for it than a number.
export function formatValue(value: unknown, unit?: string): string {
  if (typeof value === "string") return value;
  if (typeof value !== "number" || !Number.isFinite(value)) return "–";
  switch (unit) {
    case "percent":
      return `${value.toFixed(1)} %`;
    case "bytes":
      return formatBytes(value);
    case "bytes/s":
      return `${formatBytes(value)}/s`;
    case "seconds":
      return `${value} s`;
    default:
      return value.toLocaleString();
  }
}

// formatUnix shows unix seconds in the viewer's own time zone: the module runs
// in whatever zone its container has, the reader does not.
export function formatUnix(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString([], {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export type Target = { kind: "route"; to: string } | { kind: "external"; url: string };

// linkTarget turns what a module wrote as a link into where the panel will go,
// or nothing. Only three shapes are links; a module's own string never becomes
// an href of its own.
export function linkTarget(href: unknown, module: string): Target | null {
  if (typeof href !== "object" || href === null) return null;
  const h = href as Record<string, unknown>;

  if (typeof h.path === "string") {
    const [pathname, search, ...rest] = h.path.split("?");
    if (!validModulePagePath(pathname) || rest.length || h.path.includes("#")) return null;
    if (h.query !== undefined && (search !== undefined || !h.query || typeof h.query !== "object"
      || Array.isArray(h.query) || Object.values(h.query).some((v) => typeof v !== "string"))) return null;
    return { kind: "route", to: search !== undefined
      ? modulePath(module, pathname) + "?" + new URLSearchParams(search).toString()
      : modulePath(module, pathname, h.query as Record<string, string> | undefined) };
  }
  if (typeof h.service === "string" && h.service !== "") {
    return { kind: "route", to: `/services/${encodeURIComponent(h.service)}` };
  }
  if (typeof h.url === "string") {
    try {
      const u = new URL(h.url);
      if (u.protocol === "https:") return { kind: "external", url: u.href };
    } catch {
      // not a URL
    }
  }
  return null;
}

// chartTop is the top of the y axis: the largest value with a little room, so a
// peak is not glued to the frame.
export function chartTop(series: { points: Point[] }[]): number {
  let max = 0;
  for (const s of series) for (const [, v] of s.points) if (v > max) max = v;
  return max > 0 ? max * 1.15 : 1;
}

// nearest is the point of a series closest in time to t.
export function nearest(points: Point[], t: number): Point | undefined {
  let best: Point | undefined;
  for (const p of points) if (best === undefined || Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
  return best;
}

// groupStats lets a run of stat blocks sit in one row instead of one per line.
export function groupStats(blocks: Block[]): (Block | Block[])[] {
  const out: (Block | Block[])[] = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (b.type === "stat" && Array.isArray(last)) last.push(b);
    else if (b.type === "stat") out.push([b]);
    else out.push(b);
  }
  return out;
}

const fieldTypes = ["text", "select", "switch", "number", "multiselect", "textarea", "password"] as const;
type FieldType = typeof fieldTypes[number];
export type Field = { name: string; label: string; type: FieldType; required?: boolean; description?: string; placeholder?: string; value: string | string[]; options: { value: string; label: string }[] };

const text = (v: unknown): string => (typeof v === "string" ? v : "");

// strings keeps what a module sent as the fixed values of a button: names and
// strings, nothing else crosses to the action.
export function strings(v: unknown): Record<string, string> {
  if (typeof v !== "object" || v === null) return {};
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
}

// formFields reads the fields of a form block; one without a name cannot be sent.
export function formFields(v: unknown): Field[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((f): Field[] => {
    if (typeof f !== "object" || f === null || !text(f.name)) return [];
    const options = (Array.isArray(f.options) ? f.options : []).flatMap((o: Record<string, unknown>) =>
      text(o?.value) !== "" || o?.value === "" ? [{ value: text(o.value), label: text(o.label) || text(o.value) }] : [],
    );
    const type: FieldType = fieldTypes.includes(f.type) ? f.type : "text";
    const value = type === "password" ? ""
      : type === "switch" ? String(f.value === true)
      : type === "number" ? (Number.isFinite(f.value) ? String(f.value) : "")
      : type === "multiselect" ? options.filter((o: { value: string }) => Array.isArray(f.value) && f.value.includes(o.value)).map((o: { value: string }) => o.value)
      : text(f.value) || (type === "select" ? (options[0]?.value ?? "") : "");
    return [{ name: f.name, label: text(f.label) || f.name, type, value, options, required: f.required === true, description: text(f.description), placeholder: text(f.placeholder) }];
  });
}

// formDefaults is what a form holds before anybody touches it.
export function formDefaults(fields: Field[]): Record<string, string | string[]> {
  return Object.fromEntries(fields.map((f) => [f.name, f.value]));
}

export function formPayload(fields: Field[], values: ReturnType<typeof formDefaults>) {
  const entries: [string, string | string[] | number | boolean][] = [];
  for (const { name, type } of fields) {
    const value = values[name];
    if (type === "password" && !value) continue;
    if (type === "number" && (value === "" || !Number.isFinite(Number(value)))) continue;
    entries.push([name, type === "switch" ? value === "true" : type === "number" ? Number(value) : value]);
  }
  return Object.fromEntries(entries);
}

export function formIdentity(block: Block): string {
  function shape(item: Block): unknown {
    return [item.type, item.name, item.action,
      Array.isArray(item.fields) ? item.fields.map((f: Block) => [f.name, f.type]) : null,
      Array.isArray(item.children) ? item.children.map((c: Block) => shape(c)) : null];
  }
  return JSON.stringify(shape(block));
}

export function validComposition(blocks: Block[]): boolean {
  let count = 0;
  function visit(items: unknown, depth: number, names: Set<string> | null, legacy = false): boolean {
    if (!Array.isArray(items)) return false;
    for (const b of items) {
      if (!b || typeof b !== "object" || (!legacy && typeof b.type !== "string") || ++count > 200) return false;
      const container = ["group", "row", "collapse", "form"].includes(b.type);
      if (legacy && container) return false;
      if (names && (legacy || ["text", "select", "switch", "number", "multiselect", "textarea", "password"].includes(b.type)) && "name" in b) {
        if (typeof b.name !== "string" || !b.name || names.has(b.name) || names.size >= 50) return false;
        names.add(b.name);
      }
      if (!legacy && b.type === "form" && names) return false;
      if (container) {
        if (depth >= 8) return false;
        if (b.type === "form") {
          if ("children" in b && ("fields" in b || "action" in b)) return false;
          if (!visit("children" in b ? b.children : b.fields, depth + 1, new Set(), !("children" in b))) return false;
        } else if (!visit(b.children, depth + 1, names)) return false;
      }
    }
    return true;
  }
  return visit(blocks, 0, null);
}
