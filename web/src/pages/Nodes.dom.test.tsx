// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "../api/client";
import { DialogsProvider } from "../components/Dialogs";
import { Nodes } from "./Nodes";

vi.mock("@material/web/select/outlined-select.js", () => ({}));
vi.mock("@material/web/select/select-option.js", () => ({}));
vi.mock("@material/web/dialog/dialog.js", () => ({}));
vi.mock("@material/web/switch/switch.js", () => ({}));
vi.mock("@material/web/textfield/outlined-text-field.js", () => ({}));

const host = document.createElement("div");
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
let root: ReturnType<typeof createRoot>;

async function renderNodes(count = 2) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const nodes = Array.from({ length: count }, (_, i) => ({
    id: String(i), hostname: "server-" + i, status: "ready", availability: "active",
    role: "worker" as const, leader: false, firewall: "unknown" as const,
  }));
  vi.spyOn(api, "listNodes").mockResolvedValue(nodes);
  client.setQueryData(["nodes"], nodes);
  client.setQueryDefaults(["firewall-peers"], { initialData: [] });
  root = createRoot(host);
  await act(() => root.render(<QueryClientProvider client={client}>
    <DialogsProvider><Nodes /></DialogsProvider>
  </QueryClientProvider>));
}

afterEach(async () => {
  await act(() => root.unmount());
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (text: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === text)!;

test("adding a server is opt-in and cancelling does not request the join token", async () => {
  const join = vi.spyOn(api, "getJoin");
  await renderNodes();
  expect(host.querySelector("md-dialog")).toBeNull();
  expect(host.querySelector("md-outlined-text-field")).toBeNull();
  expect(host.querySelector("input[type=search]")).toBeNull();
  await act(() => button("Add server").click());
  expect(host.querySelector("md-dialog md-outlined-text-field")).toBeTruthy();
  await act(() => button("Cancel").click());
  expect(host.querySelector("md-dialog")).toBeNull();
  expect(join).not.toHaveBeenCalled();
});

test.each(["pending", "external"] as const)("%s servers can get a command without changing firewall rules", async mode => {
  const allow = vi.spyOn(api, "allowFirewallPeer");
  const join = vi.spyOn(api, "getJoin").mockResolvedValue({ role: "worker", command: "example", address: "192.0.2.1" });
  if (mode === "pending") client.setQueryData(["firewall-peers"], [{ address: "192.0.2.5", created_at: "2026-01-02T00:00:00Z" }]);
  await renderNodes();
  expect(host.querySelector(".resource-actions")?.textContent).not.toContain("Show join command");
  if (mode === "pending") {
    await act(() => button("Show command").click());
    expect(host.querySelector("md-dialog")?.textContent).toContain("192.0.2.5");
  } else {
    await act(() => button("Add server").click());
    const toggle = host.querySelector("md-switch")!;
    await act(() => {
      Object.assign(toggle, { selected: false });
      toggle.dispatchEvent(new Event("change"));
    });
  }
  expect(host.querySelector("md-outlined-text-field")).toBeNull();
  expect(join).not.toHaveBeenCalled();
  await act(() => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(join).toHaveBeenCalledWith({ role: "worker" });
  expect(allow).not.toHaveBeenCalled();
});

test("the address field owns the only error message after a rejected request", async () => {
  vi.spyOn(api, "allowFirewallPeer").mockRejectedValue({
    status: 400, error: { error: { message: "Invalid address" } },
  });
  await renderNodes();
  await act(() => button("Add server").click());
  const field = host.querySelector("md-outlined-text-field")!;
  const input = (value: string) => act(() => {
    Object.assign(field, { value });
    field.dispatchEvent(new Event("input"));
  });
  await input("bad-address");
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  expect(field.getAttribute("error-text")).toBe("Invalid address");
  expect(host.querySelector("md-dialog [role=alert]")).toBeNull();
  await input("192.0.2.1");
  expect(field.hasAttribute("error-text")).toBe(false);
});

test("a failed availability change resets only the affected node", async () => {
  vi.spyOn(api, "setNodeAvailability").mockRejectedValue({ status: 403 });
  await renderNodes();
  const fields = host.querySelectorAll("tbody md-outlined-select");
  await act(async () => {
    Object.assign(fields[0], { value: "pause" });
    fields[0].dispatchEvent(new Event("change"));
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  const current = host.querySelectorAll("tbody md-outlined-select");
  expect(current[0]).not.toBe(fields[0]);
  expect(current[1]).toBe(fields[1]);
  expect(host.querySelector("tbody tr:first-child [role=alert]")?.textContent).toContain("server-0");
});

test("larger node inventories can be searched by hostname", async () => {
  await renderNodes(6);
  const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "server-4");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
  expect(host.querySelector("tbody th")?.textContent).toBe("server-4");
});
