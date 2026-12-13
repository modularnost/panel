import { expect, test } from "vitest";
import { DEFAULT_SEED, themeCss } from "./theme";

test("themeCss has every role in both schemes, as hex", () => {
  const css = themeCss(DEFAULT_SEED);
  const [light, dark] = css.split("@media (prefers-color-scheme: dark)");
  const roles = ["primary", "error", "surface-container-high"] as const;
  const values = (part: string) => Object.fromEntries(
    roles.map((role) => {
      const m = part.match(new RegExp(`--md-sys-color-${role}:(#[0-9a-f]{6});`));
      expect(m, role).not.toBeNull();
      return [role, m![1]];
    }),
  );
  const lightValues = values(light);
  const darkValues = values(dark);
  for (const role of roles) {
    expect(lightValues[role]).not.toEqual(darkValues[role]);
  }
});

test("themeCss supports explicit light and dark overrides", () => {
  const light = themeCss(DEFAULT_SEED, "light");
  const dark = themeCss(DEFAULT_SEED, "dark");
  expect(light).toContain("color-scheme:light;");
  expect(light).not.toContain("prefers-color-scheme");
  expect(dark).toContain("color-scheme:dark;");
  expect(dark).not.toContain("prefers-color-scheme");
  expect(light).not.toEqual(dark);
});
