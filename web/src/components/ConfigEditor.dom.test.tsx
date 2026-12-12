// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { parseEnvironment } from "../compose/environment";
import ConfigEditor from "./ConfigEditor";
import { DialogsProvider } from "./Dialogs";

function Variables() {
  const [text, setText] = useState("");
  return <ConfigEditor initial={text} onChange={setText} tools environment={parseEnvironment(text)} />;
}

test("environment tools appear only when expanded and imports report duplicate names", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(() => root.render(<DialogsProvider><Variables /></DialogsProvider>));
    const toggle = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelectorAll("button")).toHaveLength(1);
    await act(() => toggle.click());
    expect(host.querySelectorAll("button")).toHaveLength(4);
    const status = host.querySelector<HTMLElement>('[role="status"]')!;
    expect(status.hidden).toBe(true);
    const input = host.querySelector("input")!;
    Object.defineProperty(input, "files", { value: [new File(["PORT=80\nPORT=81"], "local.env")] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toContain("(1)");
    expect(host.textContent).toContain("Duplicate variable PORT.");
    expect(status.hidden).toBe(false);
    await act(() => toggle.click());
    expect(host.querySelector('button[aria-label="Import .env file"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
