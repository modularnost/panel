// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { expect, test, vi } from "vitest";
import { Secrets } from "./Secrets";
import { DialogsProvider } from "../components/Dialogs";
import { api } from "../api/client";

vi.mock("@material/web/select/outlined-select.js", () => ({}));
vi.mock("@material/web/select/select-option.js", () => ({}));
vi.mock("@material/web/textfield/outlined-text-field.js", () => ({}));
vi.mock("@material/web/dialog/dialog.js", () => ({}));

test("secret rotation requires selection, excludes stacks and reports partial success", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const services = ["app", "db"].map(name => ({
    name, id: name, stack: name === "db" ? "prod" : "", image: "demo", mode: "replicated", desired: 1, running: 1, healthy: true,
  }));
  const base = { created_at: "2026-12-01T12:00:00Z", id: "old", name: "key" };
  const secrets = [
    { ...base, attachments: [{ service: "app", target: "key" }, { service: "app", target: "alt" }, { service: "db", target: "key" }] },
    { ...base, id: "new", name: "replacement", attachments: [] },
  ];
  client.setQueryData(["me"], { role: "admin" });
  client.setQueryData(["services"], services);
  client.setQueryData(["secrets"], secrets);
  vi.spyOn(api, "listSecrets").mockResolvedValue(secrets);
  vi.spyOn(api, "listServices").mockResolvedValue(services);
  const update = vi.spyOn(api, "setServiceSecret").mockResolvedValueOnce(undefined).mockRejectedValue(new Error("conflict"));
  const host = document.createElement("div");
  const root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(el => el.textContent === text)!;
  try {
    await act(() => root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/secrets/old?usage=attached"]}>
          <DialogsProvider><Routes><Route path="/secrets/:id" element={<Secrets />} /></Routes></DialogsProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ));
    expect(host.querySelector("nav a")?.getAttribute("href")).toBe("/secrets?usage=attached");
    expect(host.querySelector("h2 + .actions")?.parentElement?.textContent).toContain("Services (2)");
    expect(host.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(button("Delete secret").disabled).toBe(true);
    await act(() => button("Rotate secret").click());
    expect(button("Rotate (0)").disabled).toBe(true);
    const boxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(2);
    for (const box of boxes) await act(() => box.click());
    await act(() => button("Create a replacement secret").click());
    await act(() => button("Cancel").click());
    const select = host.querySelector("md-outlined-select")!;
    await act(() => {
      Object.assign(select, { value: "new" });
      select.dispatchEvent(new Event("change"));
    });
    await act(() => button("Rotate (2)").click());
    expect(update).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Updated 1 of 2 attachments");
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
