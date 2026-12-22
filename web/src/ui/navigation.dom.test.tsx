// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router";
import { expect, it, vi } from "vitest";
import { api } from "../api/client";
import { UiPage } from "./UiPage";
import { DialogsProvider } from "../components/Dialogs";

vi.mock("../api/client", () => ({
  api: { getModulePage: vi.fn() },
  call: (request: Promise<unknown>) => request,
  retryableQueryError: () => false,
}));

const viewer = vi.hoisted(() => ({ username: "ann", role: "viewer" }));
vi.mock("../auth", () => ({ useMe: () => ({ data: viewer }) }));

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

it("discards form input when the viewer role changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", class extends EventTarget { close() {} });
  vi.mocked(api.getModulePage).mockResolvedValue({
    ui: 2,
    blocks: [{ type: "form", children: [
      { type: "password", name: "token" },
      { type: "button", label: "Save", action: "/action/save" },
    ] }],
  });
  const client = new QueryClient();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = () => root.render(<QueryClientProvider client={client}>
    <MemoryRouter><DialogsProvider><UiPage module="metrics" path="/ui" /></DialogsProvider></MemoryRouter>
  </QueryClientProvider>);
  try {
    await act(async () => render());
    await settle();
    const password = container.querySelector<HTMLInputElement>('input[type="password"]');
    expect(password).not.toBeNull();
    if (!password) throw new Error("Missing password field");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(password, "secret");
      password.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(password.value).toBe("secret");
    viewer.role = "operator";
    await act(async () => render());
    await settle();
    expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
  } finally {
    viewer.role = "viewer";
    await act(async () => root.unmount());
    client.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
