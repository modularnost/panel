// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { api } from "../api/client";
import { Login } from "./Login";

vi.mock("../api/client", () => ({
  api: { login: vi.fn(async () => ({ username: "bob", role: "viewer" })) },
  call: (request: Promise<unknown>) => request,
}));
vi.mock("../components/TextField", () => ({
  TextField: ({ label, value, onChange }: { label: string; value?: string; onChange: (text: string) => void }) =>
    <input aria-label={label} value={value ?? ""} onInput={(event) => onChange(event.currentTarget.value)} />,
}));

test("signing in clears cached queries from a previous session", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["me"], { username: "alice", role: "admin" });
  client.setQueryData(["services"], [{ id: "svc-secret-for-alice" }]);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><MemoryRouter><Login /></MemoryRouter></QueryClientProvider>);
    });
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true }));
    });
    expect(api.login).toHaveBeenCalled();
    expect(client.getQueryData(["me"])).toEqual({ username: "bob", role: "viewer" });
    expect(client.getQueryData(["services"])).toBeUndefined();
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.unstubAllGlobals();
  }
});
