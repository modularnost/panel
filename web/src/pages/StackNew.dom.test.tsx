// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { expect, test, vi } from "vitest";
import { api } from "../api/client";
import { DialogsProvider } from "../components/Dialogs";
import { StackNew } from "./StackNew";

vi.mock("../api/client", () => ({
  api: { createStack: vi.fn(async () => ({ name: "shop" })) },
  call: (request: Promise<unknown>) => request,
}));
vi.mock("../components/TextField", () => ({
  TextField: ({ label, onChange }: { label: string; onChange: (text: string) => void }) =>
    <input aria-label={label} onInput={(event) => onChange(event.currentTarget.value)} />,
}));
vi.mock("../components/ConfigEditor", () => ({
  default: ({ initial, onChange }: { initial: string; onChange: (text: string) => void }) =>
    <textarea defaultValue={initial} onInput={(event) => onChange(event.currentTarget.value)} />,
}));
vi.mock("../components/Dialog", () => ({ Dialog: () => <div>Leave?</div> }));
vi.mock("../components/RegistrySelect", () => ({ RegistrySelect: () => null }));

test("create starts empty, blocks existing names and leaves only after success", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let resolveDeploy!: (v: { name: string }) => void;
  let rejectDeploy!: (e: Error) => void;
  vi.mocked(api.createStack).mockImplementation(() => new Promise((res, rej) => {
    resolveDeploy = res;
    rejectDeploy = rej;
  }));

  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["stacks"], [{ name: "taken" }]);
  const router = createMemoryRouter([
    { path: "/stacks/actions/create", element: <DialogsProvider><StackNew /></DialogsProvider> },
    { path: "/stacks/:name", element: <div>Stack</div> },
    { path: "/stacks", element: <div>Stacks</div> },
  ], { initialEntries: ["/stacks/actions/create"] });
  const host = document.createElement("div");
  const root = createRoot(host);
  async function waitForState(check: () => void) {
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      check();
    });
  }
  async function fill(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    await act(() => {
      field.value = value;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  try {
    await act(async () => {
      root.render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    });
    await act(async () => { await import("../components/ConfigEditor"); });
    const name = host.querySelector("input")!;
    const editor = host.querySelector("textarea")!;
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(editor.value).toBe("");
    await fill(name, "taken");
    await fill(editor, "services: {}");
    expect(submit.disabled).toBe(true);
    await fill(name, "shop");
    expect(submit.disabled).toBe(false);
    await act(async () => { await router.navigate("/stacks"); });
    expect(host.textContent).toContain("Leave?");
    const blocker = [...router.state.blockers.values()][0];
    await act(() => blocker.reset?.());

    // Submit and verify pending state stays on creation route with disabled submit.
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true })); });
    expect(router.state.location.pathname).toBe("/stacks/actions/create");
    await waitForState(() => expect(submit.disabled).toBe(true));

    // Failure keeps form fields and URL.
    await act(async () => {
      rejectDeploy(new Error("stack exists"));
    });
    await waitForState(() => expect(host.textContent).toContain("stack exists"));
    expect(router.state.location.pathname).toBe("/stacks/actions/create");
    expect(submit.disabled).toBe(false);

    // Retry and resolve navigates to the created stack.
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true })); });
    await act(async () => {
      resolveDeploy({ name: "shop" });
    });
    expect(api.createStack).toHaveBeenCalledWith("shop", { compose: "services: {}", environment: "", registry_host: "" });
    await waitForState(() => expect(router.state.location.pathname).toBe("/stacks/shop"));
  } finally {
    await act(() => root.unmount());
    router.dispose();
    client.clear();
    vi.unstubAllGlobals();
  }
});
