import { describe, expect, it } from "vitest";
import { secretInputError, secretTarget } from "./Secrets";
import { filterResources, resourceRows } from "../components/ResourceInventory";
import { encodeResourceData, isStandaloneService } from "../swarmResources";

describe("manual secret changes", () => {
  it("requires a known standalone service", () => {
    expect(isStandaloneService({})).toBe(true);
    expect(isStandaloneService({ stack: "" })).toBe(true);
    expect(isStandaloneService({ stack: "demo-stack" })).toBe(false);
    expect(isStandaloneService()).toBe(false);
  });
});

describe("secretTarget", () => {
  it.each([
    ["api-key", "api-key"],
    ["/run/secrets/api-key", "api-key"],
    ["", undefined],
    ["../api-key", undefined],
    ["/etc/api-key", undefined],
  ])("normalizes %j to %j", (input, expected) => {
    expect(secretTarget(input)).toBe(expected);
  });
});

describe("encodeResourceData", () => {
  it("encodes UTF-8 bytes", () => {
    const bytes = new TextEncoder().encode("🔐");
    expect(encodeResourceData(bytes)).toBe("8J+UkA==");
  });

  it("round-trips binary data across chunk boundaries", () => {
    const bytes = new Uint8Array(8192 * 2 + 123);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (i * 31 + 7) & 0xff;
    }
    const decoded = Uint8Array.from(atob(encodeResourceData(bytes)), (char) => char.charCodeAt(0));
    expect(decoded).toEqual(bytes);
  });
});

describe("secret inventory", () => {
  const base = { name: "db-key", id: "key", created_at: "2026-12-01T12:00:00Z" };
  const rows = resourceRows([
    { ...base, attachments: ["worker", "app", "worker", "cache"].map((service, i) => ({ service, target: String(i) })) },
    { ...base, id: "other", name: "unused", attachments: [] },
  ]);

  it("counts unique services and searches beyond the two visible names", () => {
    expect(rows[0].services).toEqual(["app", "cache", "worker"]);
    expect(filterResources(rows, " WORKER ", "attached")).toEqual([rows[0]]);
    expect(filterResources(rows, "DB-", "")).toEqual([rows[0]]);
    expect(filterResources(rows, "app", "none")).toEqual([]);
    expect(filterResources(rows, "", "none")).toEqual([rows[1]]);
  });

  it("distinguishes empty text and file inputs and accepts exactly 500 KiB", () => {
    expect(secretInputError(0, false)).toMatch(/value/);
    expect(secretInputError(0, true)).toMatch(/file/);
    expect(secretInputError(512000, true)).toBeUndefined();
    expect(secretInputError(512001, false)).toMatch(/500 KiB/);
  });
});
