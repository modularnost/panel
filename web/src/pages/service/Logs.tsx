import { LoadError } from "./LoadError";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, call } from "../../api/client";
import { LogBuffer, parseLine } from "../../logs";
import { useService } from "./Layout";
import { Select } from "../../components/Select";
import { Button } from "../../components/Button";

const TAILS = [100, 200, 500, 1000];

export function Logs() {
  const s = useService();
  const [task, setTask] = useState("");
  const [tail, setTail] = useState(200);
  const [paused, setPaused] = useState(false);
  const [view, setView] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [problem, setProblem] = useState("");
  const [connected, setConnected] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const pausedRef = useRef(false);
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  pausedRef.current = paused;

  const tasks = useQuery({
    queryKey: ["tasks", s.id],
    queryFn: () => call(api.listServiceTasks(s.id)),
    refetchInterval: 10_000,
  });

  useEffect(() => {
    const buffer = new LogBuffer();
    let dirty = false;
    stick.current = true;
    setView(null);
    setTruncated(false);
    setProblem("");
    setConnected(false);

    const params = new URLSearchParams({ tail: String(tail) });
    if (task) params.set("task", task);
    const source = new EventSource(`/api/v1/services/${s.id}/logs?${params}`);

    source.onopen = () => setConnected(true);
    source.addEventListener("line", (e) => {
      buffer.push(parseLine((e as MessageEvent).data));
      dirty = true;
    });
    source.addEventListener("problem", (e) => {
      try {
        setProblem(JSON.parse((e as MessageEvent).data).error.message);
      } catch {
        setProblem("The log stream failed.");
      }
      source.close();
      setConnected(false);
    });
    source.onerror = () => {
      setConnected(false);
      // A refused request closes the stream for good; a dropped connection is
      // retried by the browser, so only a closed source is worth reporting.
      if (source.readyState === EventSource.CLOSED) {
        setProblem((p) => p || "Could not open the log stream.");
      }
    };

    // Lines arrive in bursts; painting a few times a second is plenty.
    const paint = setInterval(() => {
      if (!dirty || pausedRef.current) return;
      setView(buffer.text());
      setTruncated(buffer.truncated);
      dirty = false;
    }, 250);

    return () => {
      clearInterval(paint);
      source.close();
    };
  }, [s.id, task, tail, attempt]);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [view]);

  const onScroll = () => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  };

  return (
    <>
      <div className="toolbar log-controls">
        <Select disabled={paused || tasks.isPending || tasks.isError} label="Replica" value={task} onChange={(v) => setTask(v)}>
            <option value="">All</option>
            {tasks.data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.slot ? `#${t.slot}` : t.id.slice(0, 8)} · {t.state}
              </option>
            ))}
          </Select>
        <Select disabled={paused} label="History" value={tail} onChange={(v) => setTail(Number(v))}>
            {TAILS.map((n) => (
              <option key={n} value={n}>
                {n} lines
              </option>
            ))}
          </Select>
        <Button variant="tonal" disabled={!!problem} onClick={() => setPaused(p => !p)}>
          {paused ? "Resume" : "Pause"}
        </Button>
      </div>
      {!connected && !problem && view !== null && <p className="muted" role="status">Reconnecting…</p>}
      {tasks.isError && <LoadError message={`Could not load replicas. ${tasks.error.message}`}
        busy={tasks.isFetching} retry={() => tasks.refetch()} />}
      {problem && <LoadError message={problem} retry={() => { setPaused(false); setAttempt(n => n + 1); }} />}
      <pre className="logbox" role="region" aria-label="Service logs" tabIndex={0} ref={box} onScroll={onScroll}>
        {view ?? (problem || paused ? null : <span role="status">{connected ? "Waiting for output…" : "Connecting…"}</span>)}
      </pre>
      {truncated && <p className="muted" role="status">Older output was trimmed to keep the latest logs.</p>}
    </>
  );
}
