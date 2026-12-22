// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { UiPage } from "./UiPage";

vi.mock("../api/client", () => ({
  api: { getModulePage: vi.fn() },
  call: (request: Promise<unknown>) => request,
  retryableQueryError: () => false,
}));

vi.mock("../auth", () => ({ useMe: () => ({ data: { username: "ann", role: "viewer" } }) }));

function Page() {
  const { "*": path = "" } = useParams();
  const navigate = useNavigate();
  return <>
    <button onClick={() => navigate(-1)}>Back</button>
    <button onClick={() => navigate(1)}>Forward</button>
    <UiPage module="metrics" path={"/" + path} />
  </>;
}

async function settle() {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, 10)); });
}

it("restores the page and query on back and forward", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", class extends EventTarget { close() {} });
  vi.mocked(api.getModulePage).mockImplementation((_module, params) => Promise.resolve({
    ui: 2,
    blocks: [{ type: "text", text: params.path + "?" + params.query },
      { type: "link", text: "Next", href: { path: "/ui/details", query: { page: "2", q: "a & b" } } }],
  }) as ReturnType<typeof api.getModulePage>);
  const client = new QueryClient();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/module/metrics/ui?page=1"]}>
        <Routes><Route path="/module/:name/*" element={<Page />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>));
    await settle();
    expect(container.textContent).toContain("/ui?page=1");
    await act(async () => container.querySelector("a")?.click());
    await settle();
    expect(container.textContent).toContain("/ui/details?page=2&q=a+%26+b");
    await act(async () => container.querySelectorAll("button")[0].click());
    await settle();
    expect(container.textContent).toContain("/ui?page=1");
    await act(async () => container.querySelectorAll("button")[1].click());
    await settle();
    expect(container.textContent).toContain("/ui/details?page=2&q=a+%26+b");
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
