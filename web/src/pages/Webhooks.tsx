import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, call, retryableQueryError } from "../api/client";
import { RefreshWarning } from "../components/RefreshWarning";
import { WebhookTable } from "../components/WebhookTable";
import { Select } from "../components/Select";
import { Button } from "../components/Button";
import { CreatedWebhook } from "../components/CreatedWebhook";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { ListTools } from "../components/ListTools";

export function Webhooks() {
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const heading = useRef<HTMLElement>(null);
  const hooks = useQuery({
    queryKey: ["webhooks"],
    queryFn: () => call(api.listWebhooks()),
  });
  const rows = hooks.isError && !retryableQueryError(hooks.error) ? undefined : hooks.data;
  const query = search.trim().toLowerCase();
  const matches = rows?.filter((h) => (h.service || h.stack || "").toLowerCase().includes(query));

  return (
    <>
      <header ref={heading} className="toolbar network-heading webhook-heading">
        <h1>Webhooks</h1>
        <Button onClick={() => setCreating(true)}><Icon name="add" size={18} />Create webhook</Button>
      </header>
      {hooks.isPending && <p role="status">Loading webhooks…</p>}
      {rows && <RefreshWarning error={hooks.error} />}
      {!rows && hooks.isError && (
        <div role="alert">
          <p className="error">{hooks.error.message}</p>
          <Button variant="text" disabled={hooks.isFetching} onClick={() => hooks.refetch()}>Retry</Button>
        </div>
      )}
      {rows?.length === 0 && (
        <section className="webhook-empty">
          <Icon name="webhook" size={32} />
          <h2>No webhooks yet</h2>
          <p>Use a webhook to redeploy a service or stack from your CI pipeline. Send a POST request to its unique URL.</p>
        </section>
      )}
      {rows && rows.length > 0 && (
        <ListTools label="Search services or stacks" value={search} onChange={setSearch}>
          {search && <Button variant="text" onClick={() => setSearch("")}>Clear filters</Button>}
        </ListTools>
      )}
      {matches && matches.length > 0 && <WebhookTable hooks={matches} />}
      {rows && rows.length > 0 && !matches?.length && <p role="status">No matching webhooks.</p>}
      {creating && <NewWebhook onClose={() => {
        setCreating(false);
        requestAnimationFrame(() => heading.current?.querySelector("button")?.focus());
      }} />}
    </>
  );
}

function NewWebhook({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<"service" | "stack">("service");
  const [target, setTarget] = useState("");
  const services = useQuery({
    queryKey: ["services"], queryFn: () => call(api.listServices()), enabled: kind === "service",
  });
  const stacks = useQuery({
    queryKey: ["stacks"], queryFn: () => call(api.listStacks()), enabled: kind === "stack",
  });
  const targets = kind === "service" ? services : stacks;
  const names = (targets.data ?? []).map((item) => item.name).sort();
  const create = useMutation({
    gcTime: 0,
    mutationFn: () => call(api.createWebhook(
      kind === "service" ? { action: "force_update", service: target } : { action: "stack_redeploy", stack: target },
    )),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ["webhooks"] }); },
  });
  if (create.data) return <CreatedWebhook path={create.data.path} onDone={onClose} />;

  return (
    <Dialog headline="Create webhook" onDismiss={onClose} dismissible={!create.isPending} actions={<>
      <Button variant="text" disabled={create.isPending} onClick={onClose}>Cancel</Button>
      <Button disabled={create.isPending || targets.isError || !names.includes(target)} onClick={() => create.mutate()}>
        {create.isPending ? "Creating…" : "Create"}
      </Button>
    </>}>
      <p>Choose what to redeploy when the webhook receives a POST request.</p>
      <div className="webhook-fields">
        <Select label="Target type" value={kind} disabled={create.isPending} onChange={(v) => {
          setKind(v === "stack" ? "stack" : "service");
          setTarget("");
          create.reset();
        }}>
          <option value="service">Service</option>
          <option value="stack">Stack</option>
        </Select>
        {targets.isPending ? <span role="status">Loading {kind}s…</span> : targets.isError ? (
          <div role="alert">
            <p className="error">Could not load {kind}s. {targets.error.message}</p>
            <Button variant="text" disabled={targets.isFetching} onClick={() => targets.refetch()}>Retry</Button>
          </div>
        ) : names.length === 0 ? <span role="status">No {kind}s available.</span> : (
          <Select key={kind} label={kind === "service" ? "Service name" : "Stack name"}
            value={names.includes(target) ? target : ""} disabled={create.isPending}
            onChange={(v) => { setTarget(v); create.reset(); }}>
            <option value="">Choose…</option>
            {names.map((name) => <option key={name} value={name}>{name}</option>)}
          </Select>
        )}
        {create.isError && <span className="error" role="alert">{create.error.message}</span>}
      </div>
    </Dialog>
  );
}
