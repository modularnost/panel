import { autocompletion } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { parseEnvironment } from "../compose/environment";
import { lintGutter, linter } from "@codemirror/lint";
import { EditorView, keymap, placeholder as editorPlaceholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { useEffect, useId, useRef, useState } from "react";
import { composeText, createComposeState } from "../compose/editorState";
import { completeCompose } from "../compose/schema";
import { type ComposeDiagnostic, validateCompose } from "../compose/validate";
import { Icon } from "./Icon";
import { Button } from "./Button";
import { FileImport } from "./FileImport";
import "./ConfigEditor.css";

const highlights = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.definition(tags.propertyName), color: "var(--md-sys-color-primary)", fontWeight: "600" },
  { tag: tags.string, color: "var(--md-sys-color-tertiary)" },
  { tag: [tags.keyword, tags.labelName, tags.typeName], color: "var(--md-sys-color-secondary)" },
  { tag: tags.comment, color: "var(--md-sys-color-on-surface-variant)", fontStyle: "italic" },
]));

const dotenv = StreamLanguage.define({
  token(stream) {
    if (stream.sol()) {
      if (stream.match(/^\s*#.*/)) return "comment";
      if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*(?==)/)) return "keyword";
    }
    if (stream.eat("=")) return "operator";
    stream.skipToEnd();
    return "string";
  },
});

type Environment = ReturnType<typeof parseEnvironment>;
type Diagnostic = ComposeDiagnostic | Environment["issues"][number];

type Props = {
  initial: string;
  onChange: (text: string) => void;
  placeholder?: string;
  tools?: boolean;
  environment?: Environment;
};

export default function ConfigEditor({ initial, onChange, placeholder, tools, environment }: Props) {
  const env = Boolean(environment);
  const label = env ? "Environment variables" : "Compose file";
  const [open, setOpen] = useState(!env);
  const frameId = useId();
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const text = useRef(initial);
  const [revision, setRevision] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!fullscreen) return;
    function exit(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) setFullscreen(false);
    }
    window.addEventListener("keydown", exit);
    return () => window.removeEventListener("keydown", exit);
  }, [fullscreen]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text.current);
      setNotice("Copied");
    } catch {
      setNotice("Clipboard unavailable. Select the text and copy it manually.");
    }
  }

  function load(value: string) {
    text.current = value;
    onChange(value);
    setNotice("");
    setDiagnostics(null);
    setRevision((n) => n + 1);
  }
  const issueCountId = useId();
  const [diagnostics, setDiagnostics] = useState<Diagnostic[] | null>(null);

  useEffect(() => {
    if (!host.current || !open) return;
    const extensions = [
      basicSetup,
      highlights,
      keymap.of([indentWithTab]),
      EditorView.contentAttributes.of({
        "aria-label": label,
        "aria-describedby": issueCountId,
        spellcheck: "false",
      }),
      placeholder ? editorPlaceholder(placeholder) : [],
      env ? dotenv : autocompletion({ override: [(context) => {
        const line = context.state.doc.lineAt(context.pos);
        const prefix = line.text.slice(0, context.pos - line.from);
        if (!context.explicit && !/[\w.+-]$|:\s*$/.test(prefix)) return null;
        return completeCompose(context.state.doc.toString(), context.pos);
      }] }),
      lintGutter(),
      linter((view) => {
        const doc = view.state.doc.toString();
        const issues = env ? parseEnvironment(doc).issues : tools && !doc ? [] : validateCompose(doc);
        setDiagnostics(issues);
        return issues.map(({ from, to, line, column, message, source }) => ({
          from, to,
          message: `${line}:${column} ${message}`,
          severity: source === "schema" ? "warning" : "error",
        }));
      }, { delay: 300 }),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        setDiagnostics(null);
        text.current = env ? update.state.doc.toString() : composeText(update.state);
        setNotice("");
        onChange(text.current);
      }),
    ];
    const view = new EditorView({
      parent: host.current,
      state: env ? EditorState.create({ doc: text.current, extensions }) : createComposeState(text.current, extensions),
    });
    editor.current = view;
    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [issueCountId, onChange, placeholder, revision, tools, env, label, open]);

  function jump({ from, to }: Diagnostic) {
    const view = editor.current;
    if (!view) return;
    view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
    view.focus();
  }

  const screenLabel = fullscreen ? "Exit fullscreen" : "Fullscreen";
  const problems = environment?.issues ?? diagnostics;
  const count = problems?.length;
  const issues = count === undefined ? "" : `${count} ${count === 1 ? "issue" : "issues"}`;
  return (
    <div className={`compose-yaml${tools ? " compose-tools" : ""}${fullscreen ? " expanded" : ""}${env ? " stack-env" : ""}`}>
      {tools ? (
        <div className="compose-toolbar">
          {environment && !fullscreen ? (
            <button type="button" className="env-toggle" aria-expanded={open} aria-controls={frameId}
              onClick={() => setOpen(!open)}>
              <Icon name="chevron_right" size={18} />
              {label}
              {environment.count > 0 && <span className="muted">({environment.count})</span>}
              {!open && !!count && <span className="compose-has-issues">{issues}</span>}
            </button>
          ) : <span className="compose-yaml-label">{label}</span>}
          {open && <>
            <FileImport label={env ? "Import .env file" : "Import Compose file"} accept={env ? ".env,text/plain" : ".yaml,.yml"}
              current={initial} onImport={load} />
            <Button type="button" variant="icon" aria-label="Copy to clipboard" disabled={!initial} onClick={copy}>
              <Icon name="content_copy" size={22} />
            </Button>
            <Button type="button" variant="icon" aria-label={screenLabel} onClick={() => setFullscreen(!fullscreen)}>
              <Icon name={fullscreen ? "fullscreen_exit" : "fullscreen"} size={22} />
            </Button>
          </>}
        </div>
      ) : <span className="compose-yaml-label">Compose file</span>}
      <div className="compose-frame" id={frameId} hidden={!open}>
        <div className="compose-host" ref={host} />
        <p hidden={tools && !count && !notice} id={issueCountId} className="muted compose-yaml-count" role="status">
          {tools ? <>
            {!!count && <span className="compose-has-issues">{issues}</span>}
            {notice && <span>{notice}</span>}
          </> : issues}
        </p>
        {!!count && (
          <ul className="compose-yaml-issues">
            {problems?.map((issue) => {
              const { line, column, message, source } = issue;
              return (
                <li key={JSON.stringify([line, column, message])}>
                  <button type="button" onClick={() => jump(issue)}>
                    <code>{line}:{column}</code>
                    <span>{source === "env" ? ".env" : source === "yaml" ? "YAML" : "Compose"}</span>
                    <span>{message}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
