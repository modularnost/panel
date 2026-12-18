import { useQuery } from "@tanstack/react-query";
import { api, call, retryableQueryError } from "../api/client";
import { Banner } from "../components/Banner";
import { RefreshWarning } from "../components/RefreshWarning";
import { formatBytes } from "../format";
import { EmptyTableRow, Table } from "../components/Table";
import "./Resources.css";

function BytePair({ first, second }: { first: number; second?: number }) {
  return (
    <td>
      <span>{formatBytes(first)}</span>
      {second !== undefined && <> / <span>{formatBytes(second)}</span></>}
    </td>
  );
}

export function Resources() {
  // The server reads two samples per container to calculate CPU usage.
  const stats = useQuery({
    queryKey: ["stats"],
    queryFn: () => call(api.listStats()),
    refetchInterval: 10_000,
  });

  const failed = stats.isError && (stats.data === undefined || !retryableQueryError(stats.error));
  const rows = failed ? undefined : stats.data;

  return (
    <>
      <h1>Resources</h1>
      <div role="status">
        {stats.isPending && <p>Loading resources…</p>}
        {failed && <p className="error">{stats.error.message}</p>}
      </div>
      {rows && <RefreshWarning error={stats.error} />}
      {rows?.some((row) => row.partial) && (
        <Banner tone="warning">Some nodes did not report; numbers cover only part of the cluster.</Banner>
      )}
      {rows && (
        <Table scrollLabel="Resource usage by service, replica and node" className="resources-table">
          <thead>
            <tr>
              <th>Service</th>
              <th>Replica</th>
              <th>Node</th>
              <th>CPU</th>
              <th>Memory</th>
              <th>Network in / out</th>
              <th>Disk read / write</th>
            </tr>
          </thead>
          <tbody>
            {!rows.length && <EmptyTableRow columns={7}>No running replicas</EmptyTableRow>}
            {rows.map((s, i) => (
              <tr key={`${s.node}/${s.service}/${s.slot}/${i}`}>
                <th scope="row">{s.service || "—"}</th>
                <td>{s.service ? s.slot || "Global" : "—"}</td>
                <td className="resource-node">{s.node}</td>
                {s.error ? (
                  <td colSpan={4} className="error">
                    {s.error}
                  </td>
                ) : (
                  <>
                    <td>{s.cpu.toFixed(1)}%</td>
                    <BytePair first={s.mem} second={s.mem_limit > 0 ? s.mem_limit : undefined} />
                    <BytePair first={s.net_rx} second={s.net_tx} />
                    <BytePair first={s.block_read} second={s.block_write} />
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
