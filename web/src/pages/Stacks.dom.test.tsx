// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { Stacks } from "./Stacks";

test("sorting keeps service rows with their stack and shortens only matching prefixes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["me"], { role: "admin" });
  client.setQueryData(["stacks"], [
    { name: "shop", managed: true, service_count: 2, running: 2, desired: 2 },
    { name: "demo", managed: false, service_count: 1, running: 1, desired: 1 },
  ]);
  client.setQueryData(["stack", "shop"], { services: [
    { id: "1", name: "shop_web", running: 1, desired: 1, swarm_updated_at: "2026-01-01T10:00:00Z" },
    { id: "2", name: "other_shop_db", running: 1, desired: 1 },
  ] });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(
      <QueryClientProvider client={client}><MemoryRouter><Stacks /></MemoryRouter></QueryClientProvider>,
    ));
    expect(host.querySelectorAll("th")).toHaveLength(4);
    expect(host.querySelector("tbody .stack-hint")?.textContent).toBe("Partial");
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Services in shop"]')!.click());
    await act(() => host.querySelector<HTMLButtonElement>("th button")!.click());
    const rows = host.querySelectorAll("tbody tr");
    expect(rows[0].textContent).toContain("shop(2)Full");
    expect(rows[1].querySelector("a")?.textContent).toBe("other_shop_db");
    expect(rows[2].querySelector("a")?.textContent).toBe("web");
    expect(rows[2].querySelector("a")?.title).toBe("shop_web");
    expect(rows[2].querySelector("a")?.getAttribute("href")).toBe("/stacks/shop/services/1");
    expect(rows[2].querySelector(".stack-hint")?.textContent).toContain("Updated");
    expect(rows[3].textContent).toContain("demo");
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

test("renders clean loading text without corrupted ellipsis", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["me"], { role: "admin" });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(
      <QueryClientProvider client={client}><MemoryRouter><Stacks /></MemoryRouter></QueryClientProvider>,
    ));
    expect(host.textContent).toBe("Loading…");
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
