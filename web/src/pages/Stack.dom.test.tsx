// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, test, vi } from "vitest";
import { DialogsProvider } from "../components/Dialogs";
import { Stack } from "./Stack";

vi.mock("../api/client", () => ({
  retryableQueryError: () => false,
  api: { deployStack: async () => ({ revision: "rev-3" }) },
  call: (request: Promise<unknown>) => request,
}));

vi.mock("../components/TextField", () => ({
  TextField: ({ label, value, onChange }: { label: string; value?: string; onChange: (text: string) => void }) =>
    <input aria-label={label} value={value ?? ""} onInput={(event) => onChange(event.currentTarget.value)} />,
}));
vi.mock("../components/ConfigEditor", () => ({
  default: ({ initial, onChange }: { initial: string; onChange: (text: string) => void }) =>
    <textarea defaultValue={initial} onInput={(event) => onChange(event.currentTarget.value)} />,
}));
vi.mock("../components/RegistrySelect", () => ({ RegistrySelect: () => null }));

test("background stack update preserves dirty draft and offers reload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["me"], { role: "admin" });
  client.setQueryData(["stack", "shop"], {
    name: "shop",
    managed: true,
    self: false,
    healthy: true,
    running: 1,
    desired: 1,
    service_count: 1,
    services: [],
    compose: "initial",
    environment: "",
    registry_host: "",
    revision: "rev-1",
    updated_at: "2026-01-01T00:00:00Z",
  });
  const router = createMemoryRouter([
    { path: "/stacks/:name", element: <DialogsProvider><Stack /></DialogsProvider> },
  ], { initialEntries: ["/stacks/shop"] });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    });
    await act(async () => { await import("../components/ConfigEditor"); });
    const textarea = host.querySelector("textarea")!;
    expect(textarea.value).toBe("initial");

    await act(() => {
      textarea.value = "local draft";
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(textarea.value).toBe("local draft");

    await act(async () => {
      client.setQueryData(["stack", "shop"], (old: Record<string, unknown>) => ({
        ...old,
        compose: "other admin",
        revision: "rev-2",
        updated_at: "2026-01-01T00:00:05Z",
      }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(host.querySelector("textarea")!.value).toBe("local draft");
    expect(host.textContent).toContain("This stack was updated on the server while you were editing.");

    const reloadBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Load server version")!;
    await act(() => reloadBtn.click());
    expect(host.querySelector("textarea")!.value).toBe("other admin");
    await act(async () => {
      const editor = host.querySelector("textarea")!;
      editor.value = "saved draft";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true })); });
    for (const [revision, compose] of [["rev-3", "saved draft"], ["rev-2", "other admin"]]) {
      await act(async () => {
        client.setQueryData(["stack", "shop"], (old: object) => ({ ...old, revision, compose }));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(host.querySelector("textarea")!.value).toBe(compose);
    }
  } finally {
    await act(() => root.unmount());
    router.dispose();
    client.clear();
    vi.unstubAllGlobals();
  }
});
