import { describe, expect, it } from "vitest";
import { LogBuffer, parseLine } from "./logs";

describe("parseLine", () => {
  it("takes the text of a line event", () => {
    expect(parseLine('{"text":"2026-10-14T03:00:00Z [1] started"}')).toBe("2026-10-14T03:00:00Z [1] started");
  });

  it("shows what it cannot parse instead of dropping it", () => {
    expect(parseLine("plain text")).toBe("plain text");
    expect(parseLine('{"other":1}')).toBe('{"other":1}');
  });
});

describe("LogBuffer", () => {
  it("keeps the newest lines through repeated bursts without rendering", () => {
    const logs = new LogBuffer(3, 100);
    for (let i = 0; i < 100; i++) logs.push(String(i));
    expect(logs.text()).toBe("97\n98\n99");
  });

  it("counts separators and keeps the newest complete lines", () => {
    const logs = new LogBuffer(10, 5);
    logs.push("ab");
    logs.push("cd");
    expect(logs.text()).toBe("ab\ncd");
    logs.push("");
    expect(logs.text()).toBe("cd\n");
    logs.push("123456");
    expect(logs.text()).toBe("23456");
    logs.push("ok");
    expect(logs.text()).toBe("ok");
  });
});
