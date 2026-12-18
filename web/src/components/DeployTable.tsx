import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Deploy } from "../api/generated";
import { mergeDeploys, nextDeployCursor } from "../deployHistory";
import { shortDigest } from "../format";
import { Button } from "./Button";
import { DeployCells } from "./DeployCells";
import { EmptyTableRow } from "./Table";
import "../pages/Deploys.css";

export function DeployTable({ deploys, limit, loadOlder }: {
  deploys: Deploy[];
  limit: number;
  loadOlder: (beforeID: number) => Promise<Deploy[]>;
}) {
  const [history, setHistory] = useState<{ rows: Deploy[]; beforeID?: number }>();
  useEffect(() => {
    setHistory((previous) => previous && { ...previous, rows: mergeDeploys(deploys, previous.rows) });
  }, [deploys]);
  const first = useRef<HTMLTableRowElement>(null);
  const more = useRef<HTMLDivElement>(null);
  const requested = useRef(false);
  const older = useMutation({
    mutationFn: loadOlder,
    onSuccess: (page) => {
      setHistory((previous) => previous && {
        rows: mergeDeploys(previous.rows, page),
        beforeID: nextDeployCursor(page, limit),
      });
    },
  });
  const rows = history?.rows ?? deploys;
  const showImage = rows.some(d => d.old_digest || d.new_digest);
  const beforeID = history ? history.beforeID : nextDeployCursor(deploys, limit);

  function loadMore() {
    if (beforeID === undefined || older.isPending) return;
    requested.current = true;
    setHistory((previous) => previous ?? { rows: deploys, beforeID });
    older.mutate(beforeID);
  }

  useEffect(() => {
    if (!requested.current || older.isPending) return;
    requested.current = false;
    if (document.activeElement === document.body || more.current?.contains(document.activeElement)) {
      (first.current ?? more.current?.querySelector("button") ?? more.current)?.focus();
    }
  }, [older.isPending]);

  return <div className="deploy-log service-deploys">
    <table className="deploy-table" aria-label="Service deploys">
      <thead><tr>{["Time", "Target", "Source", "Initiator", "Status"].map(label =>
        <th key={label} scope="col">{label}</th>)}{showImage && <th scope="col">Image</th>}</tr></thead>
      <tbody>
        {!rows.length && <EmptyTableRow columns={showImage ? 6 : 5}>No deploys yet</EmptyTableRow>}
        {rows.map(d => (
          <tr key={d.id} ref={d.id === older.data?.[0]?.id ? first : null} tabIndex={-1}>
            <DeployCells deploy={d} showStack={false} />
            {showImage && <td className="mono" data-label="Image" data-empty={!d.old_digest && !d.new_digest}>
              {[shortDigest(d.old_digest), shortDigest(d.new_digest)].filter(Boolean).join(" → ") || "—"}
            </td>}
          </tr>
        ))}
      </tbody>
    </table>
    <div className="deploy-more" ref={more} tabIndex={-1}>
      {older.isError && <p className="error" role="alert">{older.error.message}</p>}
      <span role="status">{older.isSuccess && (older.data.length
        ? `Loaded ${older.data.length} more. ${rows.length} total.` : "No more deploys.")}</span>
      {beforeID !== undefined && (
        <Button type="button" variant="outlined" disabled={older.isPending} onClick={loadMore}>
          {older.isPending ? "Loading…" : older.isError ? "Retry" : "Load more"}
        </Button>
      )}
    </div>
  </div>;
}
