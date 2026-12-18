import { memo } from "react";
import type { Deploy } from "../api/generated";
import { formatTime } from "../format";
import { Chip } from "./Chip";

export const sources = { api: "API", module: "Module", rollback: "Rollback", update: "Update", webhook: "Webhook", ui: "UI" };
export const statuses = { success: "Success", pending: "Pending", failed: "Failed" };

export const DeployCells = memo(function DeployCells({ deploy: d, showStack = true }: { deploy: Deploy; showStack?: boolean }) {
  return <>
    <td><time dateTime={d.started_at}>{formatTime(d.started_at)}</time></td>
    <td>{d.service || d.stack || "—"}{showStack && d.service && d.stack && <div className="muted">{d.stack}</div>}</td>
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
