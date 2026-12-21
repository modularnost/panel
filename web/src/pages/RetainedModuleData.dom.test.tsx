// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { api } from "../api/client";
import { RetainedModuleData } from "./Modules";

const confirm = vi.fn();
vi.mock("../components/Dialogs", () => ({ useDialogs: () => ({ confirm }) }));

test("cancelling permanent deletion sends no request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  client.setQueryData(["modules", "retained"], [{ name: "demo", service_id: "old" }]);
  const manage = vi.spyOn(api, "manageModuleData").mockImplementation(() => {
    throw new Error("unexpected purge");
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <QueryClientProvider client={client}><RetainedModuleData /></QueryClientProvider>
    ));
    confirm.mockResolvedValueOnce(false);
    await act(async () => host.querySelector("button")!.click());
    expect(confirm).toHaveBeenCalledOnce();
    expect(manage).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    manage.mockRestore();
    client.clear();
    vi.unstubAllGlobals();
  }
});
