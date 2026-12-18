import { LoadError } from "./LoadError";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";
import { api, call, retryableQueryError } from "../../api/client";
import { atLeast, useMe } from "../../auth";
import { formatBytes, memoryUse, shortDigest } from "../../format";
import { useService } from "./Layout";
import { Banner } from "../../components/Banner";
import { Button } from "../../components/Button";
import { useDialogs } from "../../components/Dialogs";
import { EmptyTableRow, Table } from "../../components/Table";
import { ActivityTime } from "../../components/ActivityTime";

export function Overview() {
  const s = useService();
  const sameUpdate = s.last_deploy_at && s.swarm_updated_at &&
    Math.floor(Date.parse(s.last_deploy_at) / 1000) === Math.floor(Date.parse(s.swarm_updated_at) / 1000);
  const { stack } = useParams();
  const me = useMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const stats = useQuery({
    queryKey: ["stats", s.name],
    queryFn: () => call(api.listStats({ service: s.name })),
    refetchInterval: 10_000,
  });

  const { confirm } = useDialogs();
  const redeploy = useMutation({
    mutationFn: () => call(api.redeployService(s.id)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["service", s.id] });
      queryClient.invalidateQueries({ queryKey: ["services"] });
      queryClient.invalidateQueries({ queryKey: ["deploys"] });
    },
  });
  const remove = useMutation({
    mutationFn: () => call(api.deleteService(s.id)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["services"] });
      navigate(stack && s.stack ? `/stacks/${encodeURIComponent(s.stack)}` : "/services", { replace: true });
    },
  });

  const confirmRemove = async () => {
    const ok = await confirm({
      title: `Remove ${s.name}?`,
      message: "Its replicas are stopped and the service is gone.",
      action: "Remove",
      danger: true,
    });
    if (ok) remove.mutate();
  };

  return (
    <>
      <dl className="facts">
        <dt>Stack</dt>
        <dd>{s.stack ? <Link to={`/stacks/${encodeURIComponent(s.stack)}`}>{s.stack}</Link> : "None"}</dd>
        <dt>Image</dt>
        <dd className="mono">{s.image}</dd>
        <dt>Digest</dt>
        <dd className="mono">{shortDigest(s.digest) || "Not pinned"}</dd>
        <dt>Mode</dt>
        <dd>{s.mode.charAt(0).toUpperCase() + s.mode.slice(1).replaceAll("-", " ")}</dd>
        <dt>Last deploy</dt>
        <dd><ActivityTime value={s.last_deploy_at} /></dd>
        {!sameUpdate && <>
          <dt>Swarm updated</dt>
          <dd><ActivityTime value={s.swarm_updated_at} /></dd>
        </>}
      </dl>

      <div className="actions">
        {atLeast(me.data?.role, "operator") && (
          <Button onClick={() => redeploy.mutate()} disabled={redeploy.isPending}>
            {redeploy.isPending ? "Redeploying…" : "Redeploy"}
          </Button>
        )}
        {atLeast(me.data?.role, "admin") && (
          <Button variant="danger" onClick={confirmRemove} disabled={remove.isPending}>
            Remove
          </Button>
        )}
      </div>
      {redeploy.isError && <p className="error" role="alert">{redeploy.error.message}</p>}
      {remove.isError && <p className="error" role="alert">{remove.error.message}</p>}
      {redeploy.isSuccess && (
        <p className="muted" role="status">
          Redeployed
          {redeploy.data.new_digest
            ? `: ${shortDigest(redeploy.data.old_digest)} → ${shortDigest(redeploy.data.new_digest)}`
            : ""}
          {redeploy.data.warnings.map((w) => (
            <span key={w} className="error">
              {" "}
              {w}
            </span>
          ))}
        </p>
      )}

      <h2>Replicas</h2>
      {stats.isPending && <p role="status">Loading replicas…</p>}
      {stats.isError && <LoadError message={stats.error.message} busy={stats.isFetching} retry={() => stats.refetch()} />}
      {stats.data?.some((row) => row.partial) && (
        <Banner tone="warning">Some nodes did not report; numbers cover only part of the cluster.</Banner>
      )}
      {stats.data && (!stats.isError || retryableQueryError(stats.error)) && (
        <Table className="service-list" scrollLabel="Replicas">
          <thead>
            <tr>
              <th>Node</th>
              <th>Replica</th>
              <th>CPU</th>
              <th>Memory</th>
              <th>Network in / out</th>
            </tr>
          </thead>
          <tbody>
            {!stats.data.length && <EmptyTableRow columns={5}>No running replicas</EmptyTableRow>}
            {stats.data.map((r, i) => (
              <tr key={`${r.node}/${r.slot}/${i}`}>
                <td data-label="Node">{r.node}</td>
                {r.error ? (
                  <td colSpan={4} className="error">
                    {r.error}
                  </td>
                ) : (
                  <>
                    <td data-label="Replica">{r.slot || ""}</td>
                    <td data-label="CPU">{r.cpu.toFixed(1)}%</td>
                    <td data-label="Memory">{memoryUse(r.mem, r.mem_limit)}</td>
                    <td data-label="Network in / out">
                      {formatBytes(r.net_rx)} / {formatBytes(r.net_tx)}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </>
  );
}
