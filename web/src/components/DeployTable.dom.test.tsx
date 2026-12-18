// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { DeployTable } from "./DeployTable";

test("polling keeps rows pushed off the first page after loading history", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const row = (id: number) => ({ id, service: `job-${id}`, stack: "batch", source: "api", old_digest: "sha256:0123456789abcdef", new_digest: "sha256:fedcba9876543210", status: "success", started_at: "2026-01-01T00:00:00Z" });
  const render = (ids: number[], images = true) => act(async () => {
    root.render(<QueryClientProvider client={client}>
      <DeployTable deploys={ids.map(id => images ? row(id) : { ...row(id), old_digest: undefined, new_digest: undefined })} limit={2} loadOlder={async () => [{ ...row(1), old_digest: undefined }]} />
    </QueryClientProvider>);
  });
  try {
    await render([]);
    expect(host.querySelector<HTMLTableCellElement>("tbody td")?.colSpan).toBe(5);
    await render([3, 2], false);
    expect(host.querySelectorAll("thead th")).toHaveLength(5);
    expect(host.querySelectorAll("tbody td[data-label]")).toHaveLength(0);
    await render([3, 2]);
    expect(host.querySelector("tbody td:nth-child(2)")?.textContent).toBe("job-3");
    expect(host.querySelector("thead th:last-child")?.textContent).toBe("Image");
    expect(host.querySelector("tbody td:last-child")?.textContent).toBe("0123456789ab → fedcba987654");
    await act(async () => { host.querySelector("button")!.click(); });
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(host.textContent).toContain("job-1");
    });
    expect(document.activeElement).toBe(host.querySelector("tbody tr:last-child"));
    expect(host.querySelector("tbody tr:last-child td:last-child")?.textContent).toBe("fedcba987654");
    expect(host.textContent).toContain("API");
    expect(host.textContent).toContain("Success");
    await render([4, 3], false);
    expect(host.querySelector("thead th:last-child")?.textContent).toBe("Image");
    expect(host.querySelector("tbody td[data-label]")?.textContent).toBe("—");
    expect(host.textContent?.match(/job-\d/g)).toEqual(["job-4", "job-3", "job-2", "job-1"]);
  } finally {
    await act(() => root.unmount());
    host.remove();
    client.clear();
    vi.unstubAllGlobals();
  }
});
