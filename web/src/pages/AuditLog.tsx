import { EmptyTableRow } from "../components/Table";
import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Navigate } from "react-router";
import { ApiError, api, call, retryableQueryError } from "../api/client";
import { atLeast, useMe } from "../auth";
import { Button } from "../components/Button";
import { Chip } from "../components/Chip";
import { RefreshWarning } from "../components/RefreshWarning";
import { formatTime } from "../format";
import { ListTools } from "../components/ListTools";
import { Select } from "../components/Select";
import "./AuditLog.css";

const PAGE_SIZE = 100;

export function AuditLog() {
  const isAdmin = atLeast(useMe().data?.role, "admin");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [hours, setHours] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const audit = useEvents(query, status, hours, isAdmin);
  if (!isAdmin) return <Navigate to="/settings" replace />;
  const filtered = Boolean(search || status || hours);
  return (
    <div className="audit-log">
      <h1>Audit log</h1>
      {(filtered || query || Boolean(audit.data?.pages[0]?.length)) && <ListTools label="Search initiator, action or target" value={search} onChange={setSearch}>
        <Select variant="compact" aria-label="HTTP status" value={status} onChange={setStatus}>
          <option value="">All statuses</option>
          <option value="2">2xx Success</option>
          <option value="3">3xx Redirect</option>
          <option value="4">4xx Client error</option>
          <option value="5">5xx Server error</option>
          {["200", "201", "204", "400", "401", "403", "404", "409", "422", "500", "503"].map(code =>
            <option key={code} value={code}>{code}</option>)}
        </Select>
        <Select variant="compact" aria-label="Period" value={hours} onChange={setHours}>
          <option value="">All time</option>
          <option value="1">Last hour</option>
          <option value="24">Last 24 hours</option>
          <option value="168">Last 7 days</option>
          <option value="720">Last 30 days</option>
        </Select>
        {filtered && <Button variant="text" onClick={() => {
          setSearch(""); setQuery(""); setStatus(""); setHours("");
        }}>Clear filters</Button>}
      </ListTools>}
      <Events key={JSON.stringify([query, status, hours])} audit={audit} filtered={Boolean(query || status || hours)} />
    </div>
  );
}

function useEvents(search: string, status: string, hours: string, isAdmin: boolean) {
  return useInfiniteQuery({
    enabled: isAdmin,
    queryKey: ["audit", search, status, hours],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => call(api.listAuditEvents({
      limit: PAGE_SIZE, before_id: pageParam || undefined, search: search || undefined,
      status: Number(status) || undefined, hours: Number(hours) || undefined,
    }, { signal })),
    getNextPageParam: last => last.length === PAGE_SIZE ? last.at(-1)?.id : undefined,
  });
}

function Events({ audit, filtered }: { audit: ReturnType<typeof useEvents>; filtered: boolean }) {
  const firstNew = useRef<HTMLTableRowElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const previous = useRef<number | null>(null);
  const [notice, setNotice] = useState("");
  const events = audit.data?.pages.flat() ?? [];
  const count = events.length;

  useEffect(() => {
    if (previous.current === null || audit.isFetching) return;
    const added = count - previous.current;
    previous.current = null;
    if (audit.isError) {
      if (document.activeElement === document.body) more.current?.querySelector("button")?.focus();
      return;
    }
    setNotice(added ? `Loaded ${added} more events. ${count} total.` : "No more events.");
    if (document.activeElement === document.body || more.current?.contains(document.activeElement)) {
      (firstNew.current ?? more.current)?.focus();
    }
  }, [audit.isFetching, audit.isError, count]);

  if (audit.isPending) return <p role="status">Loading events…</p>;
  const denied = audit.error instanceof ApiError && [401, 403].includes(audit.error.status);
  if (audit.isError && (!audit.data || denied || (!audit.isFetchNextPageError && !retryableQueryError(audit.error)))) {
    return <div ref={more} role="alert">
      <p className="error">{audit.error.message}</p>
      <Button variant="text" disabled={audit.isFetching} onClick={() => audit.refetch()}>Retry</Button>
    </div>;
  }
  return <>
    {!audit.isFetchNextPageError && <RefreshWarning error={audit.error} />}
    <table className="audit-events" aria-label="Audit log">
      <thead><tr>{["Time", "Initiator", "Action", "Target", "Status"].map(label =>
        <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>
        {!count && <EmptyTableRow columns={5}>{filtered ? "No matching audit events" : "No audit events yet"}</EmptyTableRow>}
        {events.map((event, index) => (
          <tr key={event.id} tabIndex={-1} ref={index === previous.current ? firstNew : null}>
            <td><time dateTime={event.at}>{formatTime(event.at)}</time></td>
            <td>{event.actor}</td>
            <td>{event.action || "API request"}
              <div className="mono muted">{event.method} {event.route}</div>
            </td>
            <td className="mono"><span className="audit-caption">Target </span>{event.target || "—"}</td>
            <td><Chip tone={event.status >= 400 ? "bad" : event.status < 300 ? "ok" : ""}>{event.status}</Chip></td>
          </tr>
        ))}
      </tbody>
    </table>
    <div className="audit-more" ref={more} tabIndex={-1}>
      {audit.isFetchNextPageError && <p role="alert" className="error">Could not load more events. {audit.error.message}</p>}
      <span role="status">{notice}</span>
      {audit.hasNextPage && <Button variant="outlined" disabled={audit.isFetching} onClick={() => {
        previous.current = count;
        setNotice("");
        void audit.fetchNextPage();
      }}>{audit.isFetchingNextPage ? "Loading…" : audit.isFetchNextPageError ? "Retry" : "Load more"}</Button>}
    </div>
  </>;
}
