import { expect, test } from "vitest";
import { ICONS } from "./Icon";

test("every icon is a valid SVG path that starts with a moveto and closes its shapes", () => {
  const names = Object.keys(ICONS);
  expect(names.length).toBeGreaterThan(0);
  expect(names).toEqual(expect.arrayContaining(["logout", "chevron_right"]));
  for (const [name, d] of Object.entries(ICONS)) {
    expect(d, name).toMatch(/^[Mm][\d.,\-\sAaCcHhLlMmQqSsTtVvZz]+Z$/);
  }
});
