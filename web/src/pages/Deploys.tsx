import { EmptyTableRow } from "../components/Table";
import { memo, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { Deploy } from "../api/generated";
import { ApiError, api, call, retryableQueryError } from "../api/client";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { RefreshWarning } from "../components/RefreshWarning";
import { formatTime } from "../format";
import { ListTools } from "../components/ListTools";
import { Select } from "../components/Select";
import "./Deploys.css";

const PAGE_SIZE = 100;
const SEARCH_LIMIT = 256;

type Filters = NonNullable<Parameters<typeof api.listDeploys>[0]>;
const sources = { api: "API", module: "Module", rollback: "Rollback", update: "Update", webhook: "Webhook", ui: "UI" };
const statuses = { success: "Success", pending: "Pending", failed: "Failed" };

export function Deploys() {
  const [search, setSearch] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const tooLong = Array.from(search.trim()).length > SEARCH_LIMIT;
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<keyof typeof statuses | "">("");
  const [source, setSource] = useState<keyof typeof sources | "">("");
  const [hours, setHours] = useState("");
  useEffect(() => {
    if (tooLong) return;
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search, tooLong]);

  const filtered = Boolean(search || status || source || hours);
  const history = useDeployHistory({
    search: query || undefined, status: status || undefined, source: source || undefined,
    hours: Number(hours) || undefined,
  });
  return (
    <div className="deploy-log">
      <h1>Deploys</h1>
      {(filtered || query || Boolean(history.data?.pages[0]?.length)) && <ListTools
        label="Search service, stack or initiator" value={search} onChange={setSearch}
        inputRef={inputRef} errorId={tooLong ? "deploy-search-error" : undefined}>
        <Select variant="compact" aria-label="Status" value={status}
          onChange={value => setStatus(value as typeof status)}>
          <option value="">All statuses</option>
          {Object.entries(statuses).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <Select variant="compact" aria-label="Source" value={source}
          onChange={value => setSource(value as typeof source)}>
          <option value="">All sources</option>
          {Object.entries(sources).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <Select variant="compact" aria-label="Period" value={hours} onChange={setHours}>
          <option value="">All time</option>
          <option value="1">Last hour</option>
          <option value="24">Last 24 hours</option>
          <option value="168">Last 7 days</option>
          <option value="720">Last 30 days</option>
        </Select>
        {filtered && <Button variant="text" onClick={() => {
          inputRef.current?.focus();
          setSearch(""); setQuery(""); setStatus(""); setSource(""); setHours("");
        }}>Clear filters</Button>}
      </ListTools>}
      {tooLong && <p id="deploy-search-error" className="error" role="alert">
        Use {SEARCH_LIMIT} characters or fewer. Showing previous results.
      </p>}
      <History key={JSON.stringify([query, status, source, hours])} history={history} filtered={Boolean(query || status || source || hours)} />
    </div>
  );
}

type HistoryData = InfiniteData<Deploy[], number>;

// A new deploy can shift every page by one. Reuse the overlapping slice
// between two cached pages instead of fetching the whole history again.
function cachedPage(data: HistoryData, cursor: number) {
  const exact = data.pageParams.indexOf(cursor);
  if (exact >= 0) return data.pages[exact];
  const index = data.pages.findIndex(page => page.length && page[0].id >= cursor && page.at(-1)!.id <= cursor);
  if (index < 0 || !data.pages[index + 1]) return;
  const offset = data.pages[index].findIndex(d => d.id === cursor);
  if (offset < 0) return;
  const slice = data.pages[index].slice(offset + 1).concat(data.pages[index + 1].slice(0, offset + 1));
  if (slice.length === PAGE_SIZE) return slice;
}

function useDeployHistory(filters: Filters) {
  const client = useQueryClient();
  const queryKey = ["deploys", "history", filters];
  const sweep = useRef(0);
  const visiblePages = useRef(new Set<number>());
  const history = useInfiniteQuery({
    queryKey,
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const cached = client.getQueryData<HistoryData>(queryKey);
      if (!pageParam) {
        sweep.current++;
      } else if (cached) {
        const page = cachedPage(cached, pageParam);
        if (page) {
          const oldest = page.at(-1);
          const expired = filters.hours && oldest &&
            Date.parse(oldest.started_at) <= Date.now() - filters.hours * 3600000;
          // Only gaps can gain a previously pending match. Refresh visible
          // mutable pages and rotate through the rest one at a time.
          const gaps = !oldest || page.length < PAGE_SIZE || pageParam - oldest.id !== page.length;
          const mutable = (filters.status && gaps) || page.some(d => d.status === "pending");
          const index = cached.pageParams.indexOf(pageParam);
          const next = 1 + sweep.current % Math.max(1, cached.pages.length - 1);
          if (!expired && !(mutable && (index === next || visiblePages.current.has(index)))) return page;
        }
      }
      return call(api.listDeploys({
        ...filters, limit: PAGE_SIZE, before_id: pageParam || undefined,
      }, { signal }));
    },
    getNextPageParam: last => last.length === PAGE_SIZE ? last.at(-1)?.id : undefined,
    refetchInterval: 5000,
  });
  return { ...history, visiblePages };
}

function History({ history, filtered }: { history: ReturnType<typeof useDeployHistory>; filtered: boolean }) {
  const firstNew = useRef<HTMLTableRowElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const previous = useRef<number | null>(null);
  const [notice, setNotice] = useState("");
  const pages = history.data?.pages ?? [];
  const count = pages.reduce((total, page) => total + page.length, 0);

  useEffect(() => {
    if (previous.current === null || history.isFetching) return;
    const added = count - previous.current;
    previous.current = null;
    if (history.isError) {
      if (document.activeElement === document.body) more.current?.querySelector("button")?.focus();
      return;
    }
    setNotice(added ? `Loaded ${added} more ${added === 1 ? "deploy" : "deploys"}. ${count} total.` : "No more deploys.");
    if (document.activeElement === document.body || more.current?.contains(document.activeElement)) {
      (firstNew.current ?? more.current)?.focus();
    }
  }, [history.isFetching, history.isError, count]);

  if (history.isPending) return <p role="status">Loading deploys…</p>;
  const denied = history.error instanceof ApiError && [401, 403].includes(history.error.status);
  if (history.isError && (!history.data || denied || (!history.isFetchNextPageError && !retryableQueryError(history.error)))) {
    return <div ref={more} role="alert">
      <p className="error">{history.error.message}</p>
      <Button variant="text" disabled={history.isFetching} onClick={() => history.refetch()}>Retry</Button>
    </div>;
  }
  return <>
    {!history.isFetchNextPageError && <RefreshWarning error={history.error} />}
    <table className="deploy-table" aria-label="Deploys" aria-rowcount={count ? count + 1 : undefined}>
      <thead><tr>{["Time", "Target", "Source", "Initiator", "Status"].map(label =>
        <th key={label} scope="col">{label}</th>)}</tr></thead>
      {!count ? <tbody>
        <EmptyTableRow columns={5}>{filtered ? "No matching deploys" : "No deploys yet"}</EmptyTableRow>
      </tbody> : pages.map((page, index) => page.length > 0 && (
        <DeployPage key={index} page={page} start={index * PAGE_SIZE} visiblePages={history.visiblePages}
          firstNew={index * PAGE_SIZE === previous.current ? firstNew : undefined} />
      ))}
    </table>
    <div className="deploy-more" ref={more} tabIndex={-1}>
      {history.isFetchNextPageError && <p role="alert" className="error">Could not load more deploys. {history.error.message}</p>}
      <span role="status">{notice}</span>
      {history.hasNextPage && <Button variant="outlined" disabled={history.isFetching} onClick={() => {
        previous.current = count;
        setNotice("");
        void history.fetchNextPage();
      }}>{history.isFetchingNextPage ? "Loading…" : history.isFetchNextPageError ? "Retry" : "Load more"}</Button>}
    </div>
  </>;
}

// Keep the height of offscreen pages so the scrollbar and sticky header
// remain native. A newly appended page mounts before focus moves to it.
const DeployPage = memo(function DeployPage({ page, start, firstNew, visiblePages }: {
  visiblePages: RefObject<Set<number>>;
  page: Deploy[];
  start: number;
  firstNew?: RefObject<HTMLTableRowElement | null>;
}) {
  const body = useRef<HTMLTableSectionElement>(null);
  const height = useRef(0);
  const [visible, setVisible] = useState(true);
  const [focused, setFocused] = useState(false);
  const mounted = visible || focused || Boolean(firstNew);

  useLayoutEffect(() => {
    const element = body.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const pages = visiblePages.current;
    const index = start / PAGE_SIZE;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) pages.add(index);
      else pages.delete(index);
      setVisible(entry.isIntersecting);
    }, { rootMargin: "1000px 0px" });
    observer.observe(element);
    return () => { observer.disconnect(); pages.delete(index); };
  }, [start, visiblePages]);

  useLayoutEffect(() => {
    const element = body.current;
    if (!mounted || !element) return;
    height.current = element.getBoundingClientRect().height;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      height.current = element.getBoundingClientRect().height;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [mounted, page]);

  return <tbody ref={body} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
    {mounted ? page.map((deploy, index) => (
      <tr key={deploy.id} aria-rowindex={start + index + 2} tabIndex={-1} ref={index === 0 ? firstNew : null}>
        <DeployCells deploy={deploy} />
      </tr>
    )) : <tr className="deploy-spacer" aria-hidden="true" style={{ height: height.current }}>
      <td colSpan={5} />
    </tr>}
  </tbody>;
});

const DeployCells = memo(function DeployCells({ deploy: d }: { deploy: Deploy }) {
  return <>
    <td><time dateTime={d.started_at}>{formatTime(d.started_at)}</time></td>
    <td>{d.service || d.stack || "—"}{d.service && d.stack && <div className="muted">{d.stack}</div>}</td>
    <td><span className="deploy-caption">Source </span>{sources[d.source as keyof typeof sources] ?? d.source}</td>
    <td><span className="deploy-caption">Initiator </span>{d.triggered_by || "—"}</td>
    <td>
      <Chip tone={d.status === "success" ? "ok" : d.status === "failed" ? "bad" : ""}>
        {statuses[d.status as keyof typeof statuses] ?? d.status}
      </Chip>
      {d.error && <div className="error">{d.error}</div>}
    </td>
  </>;
});
