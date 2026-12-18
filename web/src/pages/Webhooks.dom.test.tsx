// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { Webhooks } from "./Webhooks";

test("search distinguishes targets and delete identifies duplicate webhooks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["webhooks"], [
    { id: 1, action: "force_update", service: "shop_api" },
    { id: 2, action: "force_update", service: "shop_api" },
    { id: 3, action: "stack_redeploy", stack: "billing" },
  ]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(<QueryClientProvider client={client}><Webhooks /></QueryClientProvider>));
    const input = host.querySelector<HTMLInputElement>("input[type=search]")!;
    const search = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await search(" API ");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(host.querySelector('[aria-label="Delete webhook #2 for service shop_api"]')).toBeTruthy();
    await search("billing");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(host.querySelector("tbody")?.textContent).toContain("Never");
    await search("missing");
    expect(host.querySelector('[role="status"]')?.textContent).toBe("No matching webhooks");
    expect(host.querySelectorAll("thead th")).toHaveLength(4);
    expect(host.querySelector("tbody .empty-table-row td")?.getAttribute("colspan")).toBe("4");
    await act(() => host.querySelector<HTMLButtonElement>('[role="search"] button')!.click());
    expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
