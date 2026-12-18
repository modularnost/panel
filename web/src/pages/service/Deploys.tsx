import { LoadError } from "./LoadError";
import { useQuery } from "@tanstack/react-query";
import { api, call, retryableQueryError } from "../../api/client";
import { DeployTable } from "../../components/DeployTable";
import { RefreshWarning } from "../../components/RefreshWarning";
import { useService } from "./Layout";

const limit = 50;

export function ServiceDeploys() {
  const s = useService();
  const deploys = useQuery({
    queryKey: ["deploys", s.id],
    queryFn: () => call(api.listServiceDeploys(s.id, { limit })),
    refetchInterval: 5000,
  });

  if (deploys.isPending) return <p role="status">Loading…</p>;
  if (deploys.isError && (deploys.data === undefined || !retryableQueryError(deploys.error))) {
    return <LoadError message={deploys.error.message} busy={deploys.isFetching} retry={() => deploys.refetch()} />;
  }
  return (
    <>
      <RefreshWarning error={deploys.error} />
      <DeployTable
        key={s.id}
        deploys={deploys.data}
        limit={limit}
        loadOlder={(before_id) => call(api.listServiceDeploys(s.id, { limit, before_id }))}
      />
    </>
  );
}
