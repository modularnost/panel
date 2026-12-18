import { LoadError } from "./LoadError";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, call, retryableQueryError } from "../../api/client";
import { RefreshWarning } from "../../components/RefreshWarning";
import { WebhookTable } from "../../components/WebhookTable";
import { useService } from "./Layout";
import { Select } from "../../components/Select";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { CreatedWebhook } from "../../components/CreatedWebhook";

export function ServiceWebhooks() {
  const s = useService();
  const queryClient = useQueryClient();
  const heading = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<"force_update" | "stack_redeploy">("force_update");

  const hooks = useQuery({
    queryKey: ["webhooks", s.id],
    queryFn: () => call(api.listServiceWebhooks(s.id)),
  });

  const create = useMutation({
    gcTime: 0,
    mutationFn: () =>
      call(
        api.createWebhook(
          action === "force_update"
            ? { action, service: s.name }
            : { action, stack: s.stack },
        ),
      ),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["webhooks"] }); },
  });

  function close() {
    setOpen(false);
    create.reset();
    setAction("force_update");
    requestAnimationFrame(() => heading.current?.querySelector("button")?.focus());
  }

  return <>
    <header className="toolbar network-heading" ref={heading}>
      <h2>Webhooks</h2>
      <Button disabled={!hooks.isSuccess} onClick={() => setOpen(true)}>Create webhook</Button>
    </header>
    {hooks.isPending ? <p role="status">Loading webhooks…</p> :
      hooks.isError && (!hooks.data || !retryableQueryError(hooks.error)) ? (
        <LoadError message={hooks.error.message} busy={hooks.isFetching} retry={() => hooks.refetch()} />
      ) : <>
        <RefreshWarning error={hooks.error} />
        <WebhookTable hooks={hooks.data ?? []} />
      </>}
    {create.data ? <CreatedWebhook path={create.data.path} onDone={close} /> : open && (
      <Dialog headline="Create webhook" dismissible={!create.isPending} onDismiss={close} actions={<>
        <Button variant="text" disabled={create.isPending} onClick={close}>Cancel</Button>
        <Button disabled={create.isPending || !hooks.isSuccess} onClick={() => create.mutate()}>
          {create.isPending ? "Creating…" : "Create"}
        </Button>
      </>}>
        <div className="webhook-fields">
          <Select label="Redeploy" value={action} disabled={create.isPending}
            onChange={v => { setAction(v === "stack_redeploy" ? v : "force_update"); create.reset(); }}>
            <option value="force_update">Service {s.name}</option>
            {s.stack && <option value="stack_redeploy">Stack {s.stack}</option>}
          </Select>
          {create.isError && <p className="error" role="alert">{create.error.message}</p>}
        </div>
      </Dialog>
    )}
  </>;
}
