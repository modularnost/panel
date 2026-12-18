// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { Services } from "./Services";

// happy-dom lacks the form internals required by Material Web.
vi.mock("@material/web/select/outlined-select.js", () => ({}));
vi.mock("@material/web/select/select-option.js", () => ({}));

test("services combine search and health filters and clear both", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["me"], { role: "admin" });
  client.setQueryDefaults(["modules"], { staleTime: Infinity });
  client.setQueryData(["modules"], []);
  client.setQueryData(["services"], [
    { id: "1", name: "shop_web", stack: "shop", image: "nginx:stable", healthy: true },
    { id: "2", name: "worker", image: "queue:latest", healthy: false },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(
      <QueryClientProvider client={client}><MemoryRouter><Services /></MemoryRouter></QueryClientProvider>,
    ));
    const input = host.querySelector("input")!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " NGINX ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(host.querySelector("tbody a")?.textContent).toBe("shop_web");
    const health = host.querySelector<HTMLElement & { value: string }>('md-outlined-select[aria-label="Health"]')!;
    await act(() => {
      health.value = "unhealthy";
      health.dispatchEvent(new Event("change"));
    });
    expect(host.textContent).toContain("No matching services");
    expect(host.querySelectorAll("thead th")).toHaveLength(4);
    expect(host.querySelector("tbody .empty-table-row td")?.getAttribute("colspan")).toBe("4");
    await act(() => host.querySelector<HTMLButtonElement>(".list-tools button")!.click());
    expect(input.value).toBe("");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(2);
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
