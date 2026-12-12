import { expect, test } from "vitest";
import { parseEnvironment } from "./environment";

test("environment comments stay out of deployment and values remain literal", () => {
  expect(parseEnvironment(" # note\r\n\r\nA=#1=2 \r\n_B=\n")).toEqual({
    count: 2, issues: [], payload: "A=#1=2 \n_B=",
  });
});

test("environment diagnostics identify duplicates and invalid keys on their original lines", () => {
  const { count, issues } = parseEnvironment("A=1\r\n# note\r\nA=2\n1B=x\nNO_EQUALS\nB=\0");
  expect(count).toBe(1);
  expect(issues.map((issue) => issue.line)).toEqual([3, 4, 5, 6]);
  expect(issues[0]).toMatchObject({ from: 11, to: 12, message: "Duplicate variable A." });
});
