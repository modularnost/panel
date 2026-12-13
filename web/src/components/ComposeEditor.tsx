import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, lazy, Suspense, useEffect, useState } from "react";
import type { StackDetail } from "../api/generated";
import { api, call } from "../api/client";
import { parseEnvironment } from "../compose/environment";
import { invalidateStackQueries } from "../stacks";
import { Button } from "./Button";
import { TextField } from "./TextField";
import { RegistrySelect } from "./RegistrySelect";

const ConfigEditor = lazy(() => import("./ConfigEditor"));

type Props = {
  name: string;
  initial: string;
  initialEnvironment?: string;
  initialRegistry?: string;
  revision?: string;
  placeholder?: string;
};

// ComposeEditor deploys a compose file for a stack. Deploying prunes, so what
// is not in the file leaves the cluster; that is the one thing worth saying.
export function ComposeEditor({ name, initial, initialEnvironment = "", initialRegistry = "", revision = "", placeholder }: Props) {
  const [compose, setCompose] = useState(initial);
  const [environment, setEnvironment] = useState(initialEnvironment);
  const [registryHost, setRegistryHost] = useState(initialRegistry);
  const [base, setBase] = useState({ compose: initial, environment: initialEnvironment, registryHost: initialRegistry, revision });
  const [editorEpoch, setEditorEpoch] = useState(0);
  const queryClient = useQueryClient();

  const dirty = compose !== base.compose || environment !== base.environment || registryHost !== base.registryHost;
  const remoteChanged = revision !== "" && revision !== base.revision;
  const conflict = dirty && remoteChanged;

  useEffect(() => {
    if (!remoteChanged || dirty) return;
    if (queryClient.getQueryData<StackDetail>(["stack", name])?.revision !== revision) return;
    setCompose(initial);
    setEnvironment(initialEnvironment);
    setRegistryHost(initialRegistry);
    setBase({ compose: initial, environment: initialEnvironment, registryHost: initialRegistry, revision });
    setEditorEpoch((n) => n + 1);
  }, [remoteChanged, dirty, initial, initialEnvironment, initialRegistry, revision, queryClient, name]);

  const reloadServer = () => {
    setCompose(initial);
    setEnvironment(initialEnvironment);
    setRegistryHost(initialRegistry);
    setBase({ compose: initial, environment: initialEnvironment, registryHost: initialRegistry, revision });
    setEditorEpoch((n) => n + 1);
  };

  const env = parseEnvironment(environment);
  const deploy = useMutation({
    mutationFn: async (force: boolean) => {
      const result = await call(api.deployStack(name, {
        compose,
        environment: env.payload,
        registry_host: registryHost,
        expected_revision: !force && base.revision ? base.revision : undefined,
      }));
      return { ...result, saved: { compose, environment, registryHost, revision: result.revision || revision } };
    },
    onSuccess: async ({ saved }) => {
      const queryKey = ["stack", name];
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<StackDetail>(queryKey, (old) => old && ({
        ...old, compose: saved.compose, environment: saved.environment, registry_host: saved.registryHost, revision: saved.revision,
      }));
      setBase(saved);
      void invalidateStackQueries(queryClient, name);
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (env.issues.length > 0) return;
    deploy.mutate(false);
  };

  return (
    <form onSubmit={submit} className="compose">
      {conflict && (
        <div className="error" role="alert">
          This stack was updated on the server while you were editing.{" "}
          <Button type="button" variant="text" onClick={reloadServer}>Load server version</Button>{" "}
          <Button type="button" variant="text" disabled={deploy.isPending || env.issues.length > 0 || !compose.trim()} onClick={() => deploy.mutate(true)}>
            Overwrite anyway
          </Button>
        </div>
      )}
      <Suspense fallback={
        <TextField
          label="Compose file"
          type="textarea"
          value={compose}
          onChange={setCompose}
          spellCheck={false}
          placeholder={placeholder}
          rows={18}
          mono
        />
      }>
        <ConfigEditor key={`compose-${editorEpoch}`} initial={compose} onChange={setCompose} placeholder={placeholder} />
      </Suspense>
      <TextField
        label="Environment variables"
        supportingText="Optional. One NAME=value per line."
        name="environment"
        type="textarea"
        value={environment}
        onChange={setEnvironment}
        error={env.issues[0]?.message}
        spellCheck={false}
        rows={4}
        mono
      />
      <RegistrySelect value={registryHost} onChange={setRegistryHost} />
      <p className="muted">Services that are not in the file are removed.</p>
      {deploy.isError && <p className="error" role="alert">{deploy.error.message}</p>}
      {deploy.isSuccess && <p className="muted" role="status">Deployed.</p>}
      {deploy.isSuccess && deploy.data.output && <pre className="output">{deploy.data.output}</pre>}
      <Button disabled={deploy.isPending || !name || !compose.trim() || env.issues.length > 0}>
        {deploy.isPending ? "Deploying…" : "Deploy"}
      </Button>
    </form>
  );
}
