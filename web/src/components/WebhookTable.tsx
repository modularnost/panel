import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { api, call } from "../api/client";
import type { Webhook } from "../api/generated";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { RelativeTime, useClock } from "./RelativeTime";
import { EmptyTableRow, Table } from "./Table";
import "./WebhookTable.css";

function target(h: Webhook) {
  return h.action === "force_update" ? h.service : h.stack;
}

function describe(h: Webhook) {
  return `webhook #${h.id} for ${h.action === "force_update" ? "service" : "stack"} ${target(h)}`;
}

export function WebhookTable({ hooks, filtered = false }: { hooks: Webhook[]; filtered?: boolean }) {
  const client = useQueryClient();
  const now = useClock();
  const [selected, setSelected] = useState<Webhook | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const remove = useMutation({
    mutationFn: (id: number) => call(api.deleteWebhook(id)),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["webhooks"] });
      close();
    },
  });
  function close() {
    const button = trigger.current;
    const main = button?.closest("main");
    const row = button?.closest("tr");
    const neighbor = row?.nextElementSibling ?? row?.previousElementSibling;
    setSelected(null);
    remove.reset();
    requestAnimationFrame(() => {
      if (button?.isConnected) button.focus();
      else (neighbor?.querySelector<HTMLElement>("td:last-child button") ??
        main?.querySelector<HTMLElement>("input[type=search], .toolbar button"))?.focus();
    });
  }

  return (
    <>
      <Table className="webhook-table" aria-label="Webhooks">
        <thead>
          <tr>{["Target", "Type", "Last used", "Actions"].map((title) => <th key={title} scope="col">{title}</th>)}</tr>
        </thead>
        <tbody>
          {!hooks.length && <EmptyTableRow columns={4}>{filtered ? "No matching webhooks" : "No webhooks yet"}</EmptyTableRow>}
          {hooks.map((h) => (
            <tr key={h.id}>
              <th scope="row">{target(h)} <span className="muted">#{h.id}</span></th>
              <td>{h.action === "force_update" ? "Service" : "Stack"}</td>
              <td><span className="webhook-caption">Last used </span>
                {h.last_triggered_at ? <RelativeTime value={h.last_triggered_at} now={now} /> : "Never"}
              </td>
              <td>
                <Button variant="text" aria-label={`Delete ${describe(h)}`}
                  onClick={(event) => { trigger.current = event.currentTarget; setSelected(h); }}>
                  Delete
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {selected && (
        <Dialog headline={`Delete webhook #${selected.id}?`} dismissible={!remove.isPending}
          onDismiss={close} actions={<>
            <Button variant="text" disabled={remove.isPending} onClick={close}>Cancel</Button>
            <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(selected.id)}>
              {remove.isPending ? "Deleting…" : "Delete"}
            </Button>
          </>}>
          <p className="webhook-confirm">Calls to {describe(selected)} will stop working.</p>
          {remove.isError && <p className="error" role="alert">{remove.error.message}</p>}
        </Dialog>
      )}
    </>
  );
}
