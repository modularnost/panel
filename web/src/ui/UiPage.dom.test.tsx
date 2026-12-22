// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api/client";
import { DialogsProvider } from "../components/Dialogs";
import { UiPage } from "./UiPage";
import type { Block } from "./document";

vi.mock("../api/client", () => ({
  api: { getModulePage: vi.fn(), runModuleAction: vi.fn() },
  call: (request: Promise<unknown>) => request,
  retryableQueryError: () => false,
}));

const getModulePage = vi.mocked(api.getModulePage);
const runModuleAction = vi.mocked(api.runModuleAction);
const hasElementInternals = "attachInternals" in HTMLElement.prototype;
let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("EventSource", class extends EventTarget {
    close() {}
  });
  // Happy DOM lacks the ElementInternals hooks Material Web uses for form controls.
  if (!hasElementInternals) {
    Object.defineProperty(HTMLElement.prototype, "attachInternals", {
      configurable: true,
      value: () => ({ setFormValue() {}, setValidity() {} }),
    });
  }
  getModulePage.mockReset();
  runModuleAction.mockReset().mockResolvedValue({ message: "Action complete." });
  queryClient = new QueryClient();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  container.remove();
  if (!hasElementInternals) Reflect.deleteProperty(HTMLElement.prototype, "attachInternals");
  vi.unstubAllGlobals();
});

async function renderPage(blocks: Block[]) {
  getModulePage.mockResolvedValue({ ui: 2, blocks });
  await act(async () => {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <DialogsProvider>
            <UiPage module="metrics" path="/overview" />
          </DialogsProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  });
  // React Query delivers its observer notifications on a timer.
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

function element<T extends Element>(parent: ParentNode, selector: string): T {
  const found = parent.querySelector<T>(selector);
  if (!found) throw new Error(`Missing element matching ${selector}`);
  return found;
}

it("renders text, stats, facts, and table content as literal text", async () => {
  const script = "<script>window.moduleRan = true</script>";
  await renderPage([
    { type: "text", text: script },
    { type: "stat", label: "<em>Health</em>", value: "<em>Ready</em>" },
    { type: "facts", items: [{ label: "<em>Region</em>", value: "<em>West</em>" }] },
    { type: "table", columns: [{ key: "name", title: "<em>Service</em>" }], rows: [{ name: "<em>worker</em>" }] },
  ]);

  expect(container.querySelector("p")?.textContent).toBe(script);
  expect(container.querySelector(".stat-label")?.textContent).toBe("<em>Health</em>");
  expect(container.querySelector(".stat-value")?.textContent).toBe("<em>Ready</em>");
  expect(container.querySelector("dt")?.textContent).toBe("<em>Region</em>");
  expect(container.querySelector("dd")?.textContent).toBe("<em>West</em>");
  expect(container.querySelector("th")?.textContent).toBe("<em>Service</em>");
  expect(container.querySelector("td")?.textContent).toBe("<em>worker</em>");
  expect(container.querySelector("script, em")).toBeNull();
});

it("renders only HTTPS URLs and in-panel paths as links", async () => {
  await renderPage([
    { type: "link", text: "Script", href: { url: "javascript:alert(1)" } },
    { type: "link", text: "Insecure site", href: { url: "http://example.com/help" } },
    { type: "link", text: "Secure site", href: { url: "https://example.com/help" } },
    { type: "link", text: "History", href: { path: "/history?range=24h" } },
  ]);

  expect(container.textContent).toContain("Script");
  expect(container.textContent).toContain("Insecure site");
  expect(Array.from(container.querySelectorAll("a"), (link) => [link.textContent, link.getAttribute("href")])).toEqual([
    ["Secure site", "https://example.com/help"],
    ["History", "/module/metrics/history?range=24h"],
  ]);
});

it("posts a button action only after the panel dialog is confirmed", async () => {
  await renderPage([
    { type: "button", label: "Clear history", confirm: "Clear this module's history?", action: "/action/clear", values: { range: "24h" } },
  ]);

  const button = element<HTMLButtonElement>(container, "button");
  await act(async () => button.click());

  const dialog = element(container, "md-dialog[open]");
  expect(dialog.querySelector('[slot="headline"]')?.textContent).toBe("Clear this module's history?");
  expect(runModuleAction).not.toHaveBeenCalled();

  const cancel = element<HTMLButtonElement>(dialog, 'button[type="button"]');
  expect(cancel.textContent).toBe("Cancel");
  await act(async () => cancel.click());
  expect(container.querySelector("md-dialog")).toBeNull();
  expect(runModuleAction).not.toHaveBeenCalled();

  await act(async () => button.click());
  const confirm = element<HTMLButtonElement>(container, 'md-dialog[open] button[form="dialog-form"]');
  expect(confirm.textContent).toBe("Clear history");
  await act(async () => confirm.click());

  expect(runModuleAction).toHaveBeenCalledExactlyOnceWith("metrics", {
    page: "/overview", action: "/action/clear", values: { range: "24h" },
  });
});

it("submits edited fields and untouched defaults from a form", async () => {
  await renderPage([
    {
      type: "form",
      action: "/action/save",
      submit: "Save settings",
      fields: [
        { type: "text", name: "tag", label: "Tag", value: "v1" },
        { type: "select", name: "range", label: "Range", options: [{ value: "1h" }, { value: "24h" }] },
        { type: "switch", name: "enabled", label: "Enabled", value: false },
      ],
    },
  ]);

  const tag = element<HTMLElement & { value: string }>(container, "md-outlined-text-field");
  const enabled = element<HTMLElement & { selected: boolean }>(container, "md-switch");
  await act(async () => {
    tag.value = "v2";
    tag.dispatchEvent(new Event("input", { bubbles: true }));
    enabled.selected = true;
    enabled.dispatchEvent(new Event("change", { bubbles: true }));
  });

  const submit = element<HTMLButtonElement>(container, "form button");
  expect(submit.textContent).toBe("Save settings");
  await act(async () => submit.click());

  expect(runModuleAction).toHaveBeenCalledExactlyOnceWith("metrics", {
    page: "/overview", action: "/action/save", values: { tag: "v2", range: "1h", enabled: true },
  });
});

it("shows an unsupported block and keeps rendering the rest of the document", async () => {
  await renderPage([
    { type: "text", text: "Before the unknown block" },
    { type: "future_widget" },
    { type: "text", text: "After the unknown block" },
  ]);

  expect(Array.from(container.querySelectorAll("p"), (p) => p.textContent)).toEqual([
    "Before the unknown block",
    "This page has a block this panel does not know: future_widget.",
    "After the unknown block",
  ]);
});

it("keeps typed empty values, omits passwords and displays validation errors", async () => {
  runModuleAction.mockResolvedValueOnce({ message: "", error: { fields: { count: "Too small" } } });
  await renderPage([{ type: "form", action: "/action/save", fields: [
    { type: "number", name: "count", value: 0 },
    { type: "switch", name: "enabled", value: false },
    { type: "multiselect", name: "tags", options: [{ value: "a" }] },
    { type: "textarea", name: "notes", value: "hello" },
    { type: "password", name: "token", value: "saved" },
  ] }]);
  expect(element<HTMLInputElement>(container, 'input[type="password"]').value).toBe("");
  await act(async () => element<HTMLButtonElement>(container, "form button").click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/save", values: { count: 0, enabled: false, tags: [], notes: "hello" },
  });
  expect(container.textContent).toContain("Too small");
  expect(getModulePage).toHaveBeenCalledOnce();
});

it("renders composed blocks and submits nested fields without prefilled passwords", async () => {
  await renderPage([{ type: "group", children: [
    { type: "badge", text: "Ready", tone: "ok" },
    { type: "divider" },
    { type: "collapse", label: "Settings", children: [
      { type: "form", children: [
        { type: "row", children: [
          { type: "text", name: "title", value: "Shop", label: "Title" },
          { type: "password", name: "token", value: "secret", label: "Token" },
        ] },
        { type: "button", label: "Save", action: "/action/save" },
      ] },
    ] },
  ] }]);
  const details = element<HTMLDetailsElement>(container, "details");
  expect(element(details, "summary").textContent).toBe("Settings");
  await act(async () => element<HTMLElement>(details, "summary").click());
  expect(details.open).toBe(true);
  expect(element<HTMLInputElement>(container, 'input[type="password"]').value).toBe("");
  expect(element(container, ".chip.ok").textContent).toBe("Ready");
  await act(async () => element<HTMLButtonElement>(container, "form button").click());
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/save", values: { title: "Shop" },
  });
});

it("rejects nested forms and excessive descendants", async () => {
  await renderPage([{ type: "form", children: [{ type: "group", children: [{ type: "form", children: [] }] }] }]);
  expect(container.textContent).toContain("invalid block structure");
  expect(container.querySelector("form")).toBeNull();
});

it("confirms the selected composed action before submitting", async () => {
  await renderPage([{ type: "form", children: [
    { type: "text", name: "name", value: "Shop" },
    { type: "button", label: "Save", action: "/action/save" },
    { type: "button", label: "Delete", action: "/action/delete", confirm: "Delete this shop?", tone: "danger" },
  ] }]);
  const buttons = container.querySelectorAll<HTMLButtonElement>("form button");
  await act(async () => buttons[1].click());
  expect(runModuleAction).not.toHaveBeenCalled();
  const confirm = element<HTMLButtonElement>(container, 'md-dialog[open] button[form="dialog-form"]');
  await act(async () => confirm.click());
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/delete", values: { name: "Shop" },
  });
});

it("retains edits across refresh and clears secrets when the form shape changes", async () => {
  const form: Block = { type: "form", children: [
    { type: "text", name: "name", value: "Initial" },
    { type: "password", name: "token" },
    { type: "button", label: "Save", action: "/action/save" },
  ] };
  await renderPage([form]);
  const name = element<HTMLElement & { value: string }>(container, "md-outlined-text-field");
  const password = element<HTMLInputElement>(container, 'input[type="password"]');
  await act(async () => {
    name.value = "Edited";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(password, "secret");
    password.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const query = queryClient.getQueryCache().find({ queryKey: ["ui", "metrics", "/overview"], exact: false });
  if (!query) throw new Error("Missing page query");
  await act(async () => {
    queryClient.setQueryData(query.queryKey, (old: Record<string, unknown>) => ({
      ...old, blocks: [{ ...form, children: [
        { type: "text", name: "name", value: "Updated" },
        { type: "password", name: "token" },
        { type: "button", label: "Save", action: "/action/save" },
      ] }],
    }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(element<HTMLElement & { value: string }>(container, "md-outlined-text-field").value).toBe("Edited");
  await act(async () => {
    queryClient.setQueryData(query.queryKey, (old: Record<string, unknown>) => ({
      ...old, blocks: [{ ...form, children: [
        { type: "text", name: "name", value: "Updated" },
        { type: "text", name: "token", value: "" },
        { type: "button", label: "Save", action: "/action/save" },
      ] }],
    }));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await act(async () => element<HTMLButtonElement>(container, "form button").click());
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/save", values: { name: "Updated", token: "" },
  });
});

it("prevents duplicate submissions and retains non-secret edits after a failed request", async () => {
  let reject!: (reason: Error) => void;
  runModuleAction.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  await renderPage([{ type: "form", action: "/action/save", fields: [{ type: "text", name: "name", value: "Shop" }] }]);
  const form = element<HTMLFormElement>(container, "form");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(runModuleAction).toHaveBeenCalledTimes(1);
  await act(async () => {
    reject(new Error("Request failed"));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(element<HTMLElement & { value: string }>(container, "md-outlined-text-field").value).toBe("Shop");
  expect(container.textContent).toContain("Request failed");
});

it("submits on Enter from a text field and sends typed values", async () => {
  await renderPage([{ type: "form", action: "/action/save", fields: [
    { type: "text", name: "name", value: "Initial" },
    { type: "number", name: "count", value: 0 },
    { type: "password", name: "password" },
  ] }]);
  const field = element<HTMLElement & { value: string }>(container, "md-outlined-text-field");
  const form = element<HTMLFormElement>(container, "form");
  Object.defineProperty(field, "form", { configurable: true, value: form });
  await act(async () => {
    field.value = "Typed";
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/save", values: { name: "Typed", count: 0 },
  });
});

it("shows composed field metadata and server errors and submits the clicked action", async () => {
  runModuleAction.mockResolvedValueOnce({ message: "", error: { fields: { name: "Name is required" } } });
  await renderPage([{ type: "form", children: [
    { type: "text", name: "name", label: "Name", description: "Service name", placeholder: "Enter name", required: true },
    { type: "password", name: "password" },
    { type: "button", label: "Check", action: "/action/check" },
    { type: "button", label: "Save", action: "/action/save" },
  ] }]);
  const field = element<HTMLElement & { label: string; placeholder: string; errorText: string }>(container, "md-outlined-text-field");
  expect(field.label).toContain("Name *");
  expect(field.placeholder).toBe("Enter name");
  expect(container.textContent).toContain("Service name");
  const buttons = container.querySelectorAll<HTMLButtonElement>("form button");
  await act(async () => buttons[0].click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/check", values: { name: "" },
  });
  expect(field.errorText).toBe("Name is required");
  await act(async () => buttons[1].click());
  expect(runModuleAction).toHaveBeenLastCalledWith("metrics", {
    page: "/overview", action: "/action/save", values: { name: "" },
  });
});

it("filters searchable selections while retaining the selected option", async () => {
  const options = Array.from({ length: 12 }, (_, i) => ({ value: String(i), label: `Option ${i}` }));
  await renderPage([{ type: "form", action: "/action/save", fields: [
    { type: "select", name: "choice", label: "Choice", value: "0", options },
  ] }]);
  const search = element<HTMLElement & { value: string }>(container, "md-outlined-text-field");
  await act(async () => {
    search.value = "11";
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const choices = Array.from(container.querySelectorAll("md-select-option"), el => (el as HTMLElement & { value: string }).value);
  expect(choices).toEqual(["0", "11"]);
  expect(runModuleAction).not.toHaveBeenCalled();
});

it("uses the first composed action for implicit submission", async () => {
  await renderPage([{ type: "form", children: [
    { type: "text", name: "name", value: "Shop" },
    { type: "button", label: "Check", action: "/action/check" },
    { type: "button", label: "Save", action: "/action/save" },
  ] }]);
  await act(async () => element<HTMLFormElement>(container, "form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(runModuleAction).toHaveBeenCalledWith("metrics", {
    page: "/overview", action: "/action/check", values: { name: "Shop" },
  });
});
