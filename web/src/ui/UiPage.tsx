import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef } from "react";
import { useMe } from "../auth";
import { Link, useSearchParams } from "react-router";
import { api, call, retryableQueryError } from "../api/client";
import { RefreshWarning } from "../components/RefreshWarning";
import { Banner } from "../components/Banner";
import { Chip, type Tone } from "../components/Chip";
import { EmptyTableRow, Table } from "../components/Table";
import { ButtonBlock, ComposedForm, FormBlock, useComposedForm } from "./Action";
import { Chart, CursorProvider, type ChartBlock } from "./Chart";
import { type Block, formIdentity, formatUnix, formatValue, groupStats, linkTarget, validComposition } from "./document";

// queryFor is what the module is asked: what the panel's own URL carries (a
// chart's range), with the context of a tab on top, which the URL cannot set.
export function queryFor(context: string, search: URLSearchParams): string {
  const q = new URLSearchParams(search);
  for (const [k, v] of new URLSearchParams(context)) q.set(k, v);
  return q.toString();
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : [];

// UiPage draws a module's document. It asks again when the module says the page
// changed, and when the query (a chart's range) does.
export function UiPage({ module, path, context = "" }: { module: string; path: string; context?: string }) {
  const [search] = useSearchParams();
  const queryClient = useQueryClient();
  const query = queryFor(context, search);
  const me = useMe();
  const identity = JSON.stringify([me.data?.username, me.data?.role]);
  const queryKey = ["ui", module, path, query, identity] as const;

  const page = useQuery({
    queryKey,
    queryFn: async ({ signal }) => ({
      ...(await call(api.getModulePage(module, { path, query }, { signal }))),
      // Placeholder data keeps the identity of the document it displays.
      documentKey: JSON.stringify(queryKey),
    }),
    retry: (failureCount, error) => failureCount < 1 && retryableQueryError(error),
  });

  useEffect(() => {
    const events = new EventSource(`/api/v1/modules/${encodeURIComponent(module)}/events?path=${encodeURIComponent(path)}`);
    const refetch = () => queryClient.invalidateQueries({ queryKey: ["ui", module, path, query, identity] });
    // The first open has just been fetched; a later one is a reconnect, and
    // events may have been missed in between.
    let opened = false;
    events.onopen = () => {
      if (opened) refetch();
      opened = true;
    };
    events.addEventListener("changed", refetch);
    return () => events.close();
  }, [module, path, query, identity, queryClient]);

  if (page.isPending) return <p>Loading…</p>;
  if (page.isError && (page.data === undefined || !retryableQueryError(page.error))) {
    return <p className="error">{page.error.message}</p>;
  }

  if (!validComposition(page.data.blocks as Block[])) return <p className="error">This page has an invalid block structure.</p>;

  return (
    <CursorProvider>
      <div className="ui-page">
        <RefreshWarning error={page.error} />
        <BlockList blocks={page.data.blocks as Block[]} module={module} page={path} documentKey={page.data.documentKey} />
      </div>
    </CursorProvider>
  );
}

function BlockList({ blocks, module, page, documentKey }: { blocks: Block[]; module: string; page: string; documentKey: string }) {
  return <>{groupStats(blocks).map((b, i) => Array.isArray(b)
    ? <div className="stats" key={i}>{b.map((s, j) => <Stat key={j} block={s} />)}</div>
    : <BlockView key={i} block={b} module={module} page={page} documentKey={documentKey} />)}</>;
}

function BlockView({ block, module, page, documentKey }: { block: Block; module: string; page: string; documentKey: string }) {
  const form = useComposedForm();
  if (form && typeof block.name === "string" && ["text", "select", "switch", "number", "multiselect", "textarea", "password"].includes(block.type)) {
    return <>{form.field(block)}</>;
  }
  const children = () => <BlockList blocks={list(block.children) as Block[]} module={module} page={page} documentKey={documentKey} />;
  if (form && block.type === "button") return <>{form.button(block)}</>;
  if (form && block.type === "form") return <p className="muted">Nested forms are unsupported.</p>;
  switch (block.type) {
    case "group":
      return <div className="ui-group">{children()}</div>;
    case "row":
      return <div className="ui-row">{children()}</div>;
    case "collapse":
      return <details className="ui-collapse"><summary>{str(block.label)}</summary><div className="ui-group">{children()}</div></details>;
    case "divider":
      return <hr className="ui-divider" />;
    case "badge":
      return <Chip tone={block.tone === "ok" || block.tone === "bad" ? block.tone : ""}>{str(block.text)}</Chip>;
    case "heading":
      return block.level === 1 ? <h2>{str(block.text)}</h2> : <h3>{str(block.text)}</h3>;
    case "text":
      return <p className={block.tone === "muted" ? "muted" : undefined}>{str(block.text)}</p>;
    case "banner":
      return <Banner tone={block.tone === "warning" || block.tone === "error" ? block.tone : "info"}>{str(block.text)}</Banner>;
    case "code":
      return <CodeBlock key={documentKey} block={block} />;
    case "facts":
      return (
        <dl className="facts">
          {list(block.items).map((it, i) => (
            <div key={i} className="fact">
              <dt>{str(it.label)}</dt>
              <dd>{formatValue(it.value, str(it.unit))}</dd>
            </div>
          ))}
        </dl>
      );
    case "table":
      return <TableBlock block={block} module={module} />;
    case "meter":
      return <Meter block={block} />;
    case "chart":
      return <Chart block={block as ChartBlock} />;
    case "choice":
      return <Choice block={block} />;
    case "button":
      return <ButtonBlock block={block} module={module} page={page} />;
    case "form":
      if (Array.isArray(block.children)) return <ComposedForm key={JSON.stringify([documentKey, formIdentity(block)])} block={block} module={module} page={page}>{children()}</ComposedForm>;
      return <FormBlock key={JSON.stringify([documentKey, formIdentity(block)])} block={block} module={module} page={page} />;
    case "link":
      return (
        <p>
          <Target href={block.href} module={module}>
            {str(block.text)}
          </Target>
        </p>
      );
    default:
      return <p className="muted">This page has a block this panel does not know: {block.type}.</p>;
  }
}

function CodeBlock({ block }: { block: Block }) {
  const title = str(block.title);
  const text = str(block.text);
  const captionId = useId();
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [text]);

  const onScroll = () => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  return (
    <figure className="code-block">
      {title && <figcaption id={captionId}>{title}</figcaption>}
      <pre
        className="codebox"
        ref={box}
        tabIndex={0}
        role="region"
        aria-labelledby={title ? captionId : undefined}
        aria-label={title ? undefined : "Code"}
        onScroll={onScroll}
      >
        {text}
      </pre>
    </figure>
  );
}

function Stat({ block }: { block: Block }) {
  return (
    <div className="stat">
      <span className="stat-label">{str(block.label)}</span>
      <span className="stat-value">{formatValue(block.value, str(block.unit))}</span>
      {block.caption !== undefined && <span className="muted">{str(block.caption)}</span>}
    </div>
  );
}

function Meter({ block }: { block: Block }) {
  const value = Number(block.value);
  const max = Number(block.max);
  const share = max > 0 && Number.isFinite(value) ? Math.min(1, Math.max(0, value / max)) : 0;
  const unit = str(block.unit);
  return (
    <div className="meter-row">
      <span>{str(block.label)}</span>
      <div
        className={`meter${block.tone === "bad" ? " bad" : ""}`}
        role="meter"
        aria-label={str(block.label)}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
      >
        <span style={{ width: `${share * 100}%` }} />
      </div>
      <span className="muted">
        {formatValue(value, unit)} / {formatValue(max, unit)}
      </span>
    </div>
  );
}

function Choice({ block }: { block: Block }) {
  const [, setSearch] = useSearchParams();
  const param = str(block.param);
  const current = str(block.value);
  if (!param) return null;
  return (
    <div className="segmented" role="radiogroup" aria-label={param}>
      {list(block.options).map((o) => (
        <label key={str(o.value)} className={str(o.value) === current ? "selected" : undefined}>
          <input
            type="radio"
            name={`choice-${param}`}
            checked={str(o.value) === current}
            onChange={() =>
              setSearch((prev) => {
                const next = new URLSearchParams(prev);
                next.set(param, str(o.value));
                return next;
              })
            }
          />
          {str(o.label) || str(o.value)}
        </label>
      ))}
    </div>
  );
}

function Target({ href, module, children }: { href: unknown; module: string; children: React.ReactNode }) {
  const target = linkTarget(href, module);
  if (!target) return <>{children}</>;
  return target.kind === "route" ? (
    <Link to={target.to}>{children}</Link>
  ) : (
    <a href={target.url} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}

const NUMERIC = ["number", "bytes", "percent", "time"];

function cellText(value: unknown, type: string): string {
  switch (type) {
    case "bytes":
      return formatValue(value, "bytes");
    case "percent":
      return formatValue(value, "percent");
    case "time":
      return typeof value === "number" ? formatUnix(value) : "–";
    case "number":
      return formatValue(value);
    default:
      return value === null || value === undefined ? "" : String(value);
  }
}

function TableBlock({ block, module }: { block: Block; module: string }) {
  const columns = list(block.columns);
  const rows = list(block.rows);
  return (
    <Table>
      <thead>
        <tr>
          {columns.map((c, i) => (
            <th key={i} className={NUMERIC.includes(str(c.type)) || c.align === "right" ? "num" : undefined}>
              {str(c.title)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {!rows.length && <EmptyTableRow columns={columns.length}>{str(block.empty) || "No records"}</EmptyTableRow>}
        {rows.map((row, r) => (
          <tr key={r}>
            {columns.map((c, i) => {
              const type = str(c.type);
              const raw = row[str(c.key)];
              const cell = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : { text: raw };
              const tone: Tone = cell.tone === "ok" || cell.tone === "bad" ? cell.tone : "";
              const text = cellText(cell.text, type);
              return (
                <td key={i} className={NUMERIC.includes(type) || c.align === "right" ? "num" : undefined}>
                  <Target href={cell.href} module={module}>
                    {type === "chip" || tone ? <Chip tone={tone}>{text}</Chip> : text}
                  </Target>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
