// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { api } from "../api/client";
import { Deploys } from "./Deploys";

vi.mock("../components/Select", () => ({ Select: () => null }));

test("loading the last deploy focuses it without exposing image digests in the general list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const row = (id: number) => ({
    id, service: `job-${id}`, source: "api", status: "success", started_at: "2026-01-01T00:00:00Z",
  });
  const list = vi.spyOn(api, "listDeploys")
    .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => row(101 - i)))
    .mockResolvedValueOnce([{ ...row(1), new_digest: "sha256:0123456789abcdef" }]);
  const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
  try {
    await act(() => root.render(<QueryClientProvider client={client}><Deploys /></QueryClientProvider>));
    await flush();
    const button = host.querySelector("button")!;
    button.focus();
    await act(async () => button.click());
    await flush();
    expect(list.mock.calls[1][0]?.before_id).toBe(2);
    const last = host.querySelector("tbody:last-child tr:last-child")!;
    expect(document.activeElement).toBe(last);
    expect(last.textContent).not.toContain("0123456789ab");
    expect(last.children).toHaveLength(5);
    expect(host.querySelector("thead")?.textContent).not.toContain("Image");
    expect(host.textContent).toContain("101 total");

    list.mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => row(101 - i)));
    await act(async () => { await client.refetchQueries(); });
    await flush();
    expect(list).toHaveBeenCalledTimes(3);
    expect(host.querySelectorAll("tbody tr")).toHaveLength(101);

    list.mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => row(102 - i)))
      .mockResolvedValueOnce([row(2), row(1)]);
    await act(async () => { await client.refetchQueries(); });
    await flush();
    expect(list.mock.calls[4][0]?.before_id).toBe(3);
    expect(host.textContent?.match(/job-\d+/g)).toEqual(Array.from({ length: 102 }, (_, i) => `job-${102 - i}`));
  } finally {
    await act(() => root.unmount());
    host.remove();
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test("an empty history hides search and filters", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  vi.spyOn(api, "listDeploys").mockResolvedValue([]);
  try {
    await act(() => root.render(<QueryClientProvider client={client}><Deploys /></QueryClientProvider>));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(host.querySelector('[role="status"]')?.textContent).toBe("No deploys yet");
    });
    expect(host.querySelectorAll("thead th")).toHaveLength(5);
    expect(host.querySelector("tbody td")?.getAttribute("colspan")).toBe("5");
    expect(host.querySelector('[role="search"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test("an overlong search preserves results and clearing filters returns focus", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const list = vi.spyOn(api, "listDeploys").mockResolvedValue([{
    id: 1, service: "demo", source: "api", status: "success", started_at: "2026-01-01T00:00:00Z",
  }]);
  try {
    await act(() => root.render(<QueryClientProvider client={client}><Deploys /></QueryClientProvider>));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      expect(host.querySelector("input")).not.toBeNull();
    });
    const input = host.querySelector("input")!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "x".repeat(257));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
    expect(list).toHaveBeenCalledTimes(1);
    expect(host.querySelector("tbody")?.textContent).toContain("demo");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("256");
    const clear = host.querySelector("button")!;
    clear.focus();
    await act(() => clear.click());
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("");
    expect(input.hasAttribute("aria-invalid")).toBe(false);
  } finally {
    await act(() => root.unmount());
    host.remove();
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test("a shifted history reuses complete pages and unmounts offscreen rows", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const observers: IntersectionObserverCallback[] = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) { observers.push(callback); }
    observe() {}
    disconnect() {}
  });
  const client = new QueryClient();
  const host = document.createElement("div");
  const root = createRoot(host);
  const page = (first: number) => Array.from({ length: 100 }, (_, i) => ({
    id: first - i, service: `job-${first - i}`, source: "api", status: "success", started_at: "2026-01-01T00:00:00Z",
  }));
  const list = vi.spyOn(api, "listDeploys")
    .mockResolvedValueOnce(page(300)).mockResolvedValueOnce(page(200)).mockResolvedValueOnce(page(100))
    .mockResolvedValueOnce(page(301));
  const waitForCount = (count: number) => vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(host.querySelectorAll("tbody tr[aria-rowindex]")).toHaveLength(count);
  });
  try {
    await act(() => root.render(<QueryClientProvider client={client}><Deploys /></QueryClientProvider>));
    await waitForCount(100);
    for (const count of [200, 300]) {
      await act(async () => host.querySelector("button")!.click());
      await waitForCount(count);
    }
    await act(async () => { await client.refetchQueries(); });
    await waitForCount(300);
    expect(list).toHaveBeenCalledTimes(4);
    expect(host.textContent?.match(/job-\d+/g)).toEqual(Array.from({ length: 300 }, (_, i) => `job-${301 - i}`));
    const setVisible = (isIntersecting: boolean) => act(() =>
      observers[0]([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver));
    await setVisible(false);
    expect(host.querySelectorAll("tbody tr[aria-rowindex]")).toHaveLength(200);
    expect(host.querySelector("table")?.getAttribute("aria-rowcount")).toBe("301");
    await setVisible(true);
    expect(host.querySelector("tbody tr")?.textContent).toContain("job-301");
  } finally {
    await act(() => root.unmount());
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
