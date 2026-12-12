export function parseEnvironment(text: string) {
  const keys = new Set<string>();
  const issues: { from: number; to: number; line: number; column: number; source: "env"; message: string }[] = [];
  const entries: string[] = [];
  let offset = 0;
  for (const [index, row] of text.split(/\r\n?|\n/).entries()) {
    const from = offset;
    offset += row.length + 1;
    if (!row.trim() || row.trimStart().startsWith("#")) continue;
    const key = /^([a-zA-Z_][a-zA-Z0-9_]*)=/.exec(row)?.[1];
    const location = { from, line: index + 1, column: 1, source: "env" as const };
    if (!key || row.includes("\0")) {
      issues.push({ ...location, to: from + row.length, message: "Use NAME=value. Start the name with a letter or underscore and use only letters, digits and underscores." });
    } else if (keys.has(key)) {
      issues.push({ ...location, to: from + key.length, message: `Duplicate variable ${key}.` });
    } else {
      keys.add(key);
      entries.push(row);
    }
  }
  return { count: keys.size, issues, payload: entries.join("\n") };
}
