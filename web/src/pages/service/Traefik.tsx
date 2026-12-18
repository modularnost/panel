import { LoadError } from "./LoadError";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { api, call, retryableQueryError } from "../../api/client";
import { RefreshWarning } from "../../components/RefreshWarning";
import { useService } from "./Layout";
import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";

export function Traefik() {
  const s = useService();
  const queryClient = useQueryClient();
  const current = useQuery({
    queryKey: ["traefik", s.id],
    queryFn: () => call(api.getServiceTraefik(s.id)),
  });

  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [entrypoint, setEntrypoint] = useState("");
  const [resolver, setResolver] = useState("");

  useEffect(() => {
    if (!current.data) return;
    setHost(current.data.host);
    setPort(current.data.port ? String(current.data.port) : "");
    setEntrypoint(current.data.entrypoint);
    setResolver(current.data.cert_resolver);
  }, [current.data]);

  const save = useMutation({
    mutationFn: () =>
      call(
        api.setServiceTraefik(s.id, {
          host: host.trim(),
          port: port ? Number(port) : 0,
          entrypoint: entrypoint.trim(),
          cert_resolver: resolver.trim(),
        }),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["traefik", s.id] });
      queryClient.invalidateQueries({ queryKey: ["service", s.id] });
    },
  });

  const portError = port && (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    ? "Enter a port from 1 to 65535." : undefined;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!portError && !save.isPending) save.mutate();
  };

  if (current.isPending) return <p role="status">Loading…</p>;
  if (current.isError && (current.data === undefined || !retryableQueryError(current.error))) {
    return <LoadError message={current.error.message} busy={current.isFetching} retry={() => current.refetch()} />;
  }

  return (
    <form className="form" onSubmit={submit}>
      <h2>Traefik</h2>
      <RefreshWarning error={current.error} />
      <TextField label="Host" value={host} disabled={save.isPending} onChange={value => { setHost(value); save.reset(); }} placeholder="app.example.com" />
      <TextField label="Container port" value={port} disabled={save.isPending} onChange={value => { setPort(value); save.reset(); }} inputMode="numeric" error={portError} placeholder="8080" />
      <TextField label="Entrypoint" value={entrypoint} disabled={save.isPending} onChange={value => { setEntrypoint(value); save.reset(); }} placeholder="websecure" />
      <TextField label="Certificate resolver" value={resolver} disabled={save.isPending} onChange={value => { setResolver(value); save.reset(); }} placeholder="empty: plain HTTP" />
      {!host.trim() && !port && <p className="muted">With no host and no port the service is taken off Traefik.</p>}
      {save.isError && <p className="error" role="alert">{save.error.message}</p>}
      {save.isSuccess && <p role="status">Saved.</p>}
      <Button disabled={save.isPending || !!portError}>{save.isPending ? "Saving…" : "Save"}</Button>
    </form>
  );
}
