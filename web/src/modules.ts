import { queryOptions, useQuery } from "@tanstack/react-query";
import { api, call } from "./api/client";
import type { Contribution, Module, Service } from "./api/generated";
import { atLeast } from "./auth";

export const moduleCatalogQuery = queryOptions({
  queryKey: ["module-catalog"],
  queryFn: () => call(api.getModuleCatalog()),
});

export function useModules(enabled = true, poll = false) {
  return useQuery({
    queryKey: ["modules"],
    queryFn: () => call(api.listModules()),
    refetchInterval: poll ? 10_000 : false,
    enabled,
  });
}

export function permissionDescription(permission: string) {
  switch (permission) {
    case "event:read": return "Read events published by all modules and permitted panel events";
    case "event:publish": return "Publish events declared by this module";
    case "stats:read": return "Read resource statistics";
    case "service:read": return "Read Swarm services";
    case "service:image:update": return "Update images of services created by this module";
    case "service:redeploy": return "Redeploy Swarm services";
    case "service:create": return "Create Swarm services";
    default: return permission;
  }
}

type Slotted = { module: string; contribution: Contribution };

// slot lists what a role may use of one slot, from the modules that are ready.
// The server enforces page access in uiPage.
export function slot(modules: Module[] | undefined, name: Contribution["slot"], role: string | undefined): Slotted[] {
  return (modules ?? [])
    .filter((m) => m.ok)
    .flatMap((m) => m.contributions.map((contribution) => ({ module: m.name, contribution })))
    .filter(({ contribution: c }) => c.slot === name && atLeast(role, c.role));
}

// matchesLabels: the service carries every label of match, with that value.
export function matchesLabels(match: Record<string, string>, labels: Record<string, string> | undefined): boolean {
  return Object.entries(match).every(([k, v]) => labels?.[k] === v);
}

// serviceTabs are the tabs of one service: the slot, narrowed by the labels.
export function serviceTabs(modules: Module[] | undefined, role: string | undefined, s: Service): Slotted[] {
  return slot(modules, "service.tab", role).filter(({ contribution }) => matchesLabels(contribution.match, s.labels));
}

// serviceContext is what a service tab is told about its service. A module
// takes it as a convenience, not as proof: anybody can write that query.
export function serviceContext(s: Service): string {
  const q = new URLSearchParams({ name: s.name, id: s.id, stack: s.stack ?? "" });
  return `?${q}`;
}

// modulePath is the SPA route of a module's page.
export function validModulePagePath(path: string): boolean {
  return path.startsWith("/") && !/[?#\\%;\x00-\x1f\x7f]/.test(path)
    && !path.includes("//") && (path === "/" || !path.endsWith("/"))
    && !path.split("/").some((part) => part === "." || part === "..")
    && !["/manifest", "/action", "/internal"].some((p) => path === p || path.startsWith(p + "/"));
}

export function modulePath(name: string, path: string, query?: Record<string, string>): string {
  const search = query ? new URLSearchParams(query).toString() : "";
  return `/module/${encodeURIComponent(name)}/${path.replace(/^\/+/, "")}${search ? "?" + search : ""}`;
}

export function uiContribution(modules: Module[] | undefined, name: string, path: string): Contribution | undefined {
  const want = ("/" + path.replace(/^\/+/, "")).replace(/\/+$/, "") || "/";
  if (!validModulePagePath(want)) return undefined;
  return modules?.find((m) => m.name === name && m.ok)?.contributions
    .filter((c) => (c.slot === "nav" || c.slot === "service.tab") && validModulePagePath(c.path.replace(/\/+$/, "") || "/")
      && (want === (c.path.replace(/\/+$/, "") || "/")
        || ((c.path === "/ui" || c.path.startsWith("/ui/")) && want.startsWith(c.path.replace(/\/+$/, "") + "/"))))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

// envLines turns the textarea into KEY=value entries, ignoring blank lines.
export function envLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}
