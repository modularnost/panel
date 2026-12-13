// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, test, vi } from "vitest";
import { NetworkDetail, Networks } from "./Networks";
import { DialogsProvider } from "../components/Dialogs";

// happy-dom lacks the form internals required by Material Web.
vi.mock("@material/web/select/outlined-select.js", () => ({}));
vi.mock("@material/web/select/select-option.js", () => ({}));

vi.mock("@material/web/switch/switch.js", () => ({}));

test("network details identify the endpoint source, omit empty columns and copy the full ID", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const id = "0123456789abcdefghij";
  client.setQueryData(["me"], { role: "admin" });
  client.setQueryData(["networks", "", id], {
    id, name: "ops", driver: "overlay", services: [], containers: [], subnets: [],
    endpoints_partial: true, missing_endpoint_nodes: ["worker-2"],
    endpoints: [{ id: "e1", node_id: "mgr", node_name: "manager-1", name: "worker", ipv4_address: "10.0.0.2/24" },
      { id: "e1", node_id: "worker-1", name: "worker" }],
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    await act(() => root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/networks/" + id]}>
          <DialogsProvider><Routes><Route path="/networks/:id" element={<NetworkDetail />} /></Routes></DialogsProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ));
    expect(host.textContent).toContain("Endpoints (2)");
    expect(host.textContent).toContain("Unavailable nodes: worker-2");
    expect(Array.from(host.querySelectorAll('[data-label="Node"]'), el => el.textContent)).toEqual(["manager-1", "worker-1"]);
    expect(host.querySelectorAll(".network-summary .network-flag")).toHaveLength(3);
    expect(host.querySelector(".network-endpoints thead")?.textContent).toBe("EndpointNodeIPv4");
    expect(host.querySelector<HTMLButtonElement>(".danger")?.disabled).toBe(true);
    const copy = host.querySelector<HTMLButtonElement>('[aria-label="Copy full network ID"]')!;
    expect(host.querySelector("code")?.textContent).toBe("0123456789ab…");
    await act(() => copy.click());
    expect(write).toHaveBeenCalledWith(id);
    write.mockRejectedValueOnce(new Error("denied"));
    await act(() => copy.click());
    expect(host.querySelector("code")?.textContent).toBe(id);
    await act(async () => {
      client.setQueryData(["networks", "", id], { id, name: "ops", containers: [], services: [], subnets: [], endpoints_partial: true });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(host.querySelector<HTMLButtonElement>(".danger")?.disabled).toBe(true);
    expect(host.textContent).toContain("Removal requires a complete endpoint list.");
  } finally {
    write.mockRestore();
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});

test("networks keep the panel visible, expand services and find hidden subnets", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["me"], { role: "admin" });
  client.setQueryData(["networks"], [
    { id: "1", name: "ops", driver: "overlay", panel_network: true, protected: true,
      stack: "ops", services: [
        { id: "web", name: "ops_web", stack: "ops" },
        { id: "api", name: "shop_api", stack: "shop" },
      ], subnets: [] },
  ]);
  client.setQueryData(["network-nodes"], [
    { id: "w1", name: "worker", available: true, networks: [
      { id: "2", name: "bridge", driver: "bridge", protected: true, services: [], subnets: [{ subnet: "172.17.0.0/16" }] },
    ] },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(
      <QueryClientProvider client={client}><MemoryRouter><Networks /></MemoryRouter></QueryClientProvider>,
    ));
    expect(host.querySelectorAll("thead th")).toHaveLength(3);
    expect(host.querySelector("thead th:nth-child(2)")?.textContent).toBe("Scope");
    expect(host.querySelector("tbody td")?.textContent).toBe("Swarm");
    expect(host.querySelector(".network-name a[href='/stacks/ops']")).not.toBeNull();
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    await act(() => host.querySelector<HTMLButtonElement>("tbody button")!.click());
    expect(host.querySelector(".stack-child a")?.getAttribute("href")).toBe("/services/web/networks");
    expect(host.querySelectorAll('a[href="/stacks/ops"]')).toHaveLength(1);
    expect(host.querySelector('.stack-child a[href="/stacks/shop"]')?.textContent).toBe("shop");
    expect(host.querySelector(".list-tools md-switch")).not.toBeNull();
    const input = host.querySelector("input")!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "172.17.0.0/16");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("Only system networks match");
    const toggle = host.querySelector<HTMLElement & { selected: boolean }>("md-switch")!;
    await act(() => {
      toggle.selected = true;
      toggle.dispatchEvent(new Event("change"));
    });
    expect(host.querySelector("tbody a")?.getAttribute("href")).toBe("/networks/node/w1/2?q=172.17.0.0%2F16&system=1");
    expect(host.querySelector("tbody td")?.textContent).toBe("Localworker");
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
