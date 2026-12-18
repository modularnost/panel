export const MAX_LINES = 5000;
export const MAX_LOG_CHARS = 2_000_000;

// parseLine reads one "line" event. The server sends {"text": "..."}; anything
// else is shown as it arrived rather than dropped.
export function parseLine(data: string): string {
  try {
    const parsed = JSON.parse(data) as { text?: unknown };
    return typeof parsed.text === "string" ? parsed.text : data;
  } catch {
    return data;
  }
}

// Pausing stops rendering but the stream keeps delivering lines.
export class LogBuffer {
  private lines: string[] = [];
  private start = 0;
  private chars = 0;
  truncated = false;

  constructor(private readonly maxLines = MAX_LINES, private readonly maxChars = MAX_LOG_CHARS) {}

  push(line: string) {
    if (line.length > this.maxChars) {
      this.truncated = true;
      line = line.slice(-this.maxChars);
    }
    this.lines.push(line);
    this.chars += line.length + 1;
    // The final line has no trailing newline in the rendered text.
    while (this.lines.length - this.start > this.maxLines || this.chars > this.maxChars + 1) {
      this.truncated = true;
      this.chars -= this.lines[this.start].length + 1;
      this.lines[this.start++] = "";
    }
    if (this.start >= this.maxLines) {
      this.lines = this.lines.slice(this.start);
      this.start = 0;
    }
  }

  text() {
    return this.lines.slice(this.start).join("\n");
  }
}
