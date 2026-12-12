import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useBlocker, useNavigate } from "react-router";
import { api, call } from "../api/client";
import { Breadcrumbs } from "../components/Breadcrumbs";
import { Button, LinkButton } from "../components/Button";
import { parseEnvironment } from "../compose/environment";
import { Dialog } from "../components/Dialog";
import { RegistrySelect } from "../components/RegistrySelect";
import { TextField } from "../components/TextField";
import { validStackName } from "../stacks";

const ConfigEditor = lazy(() => import("../components/ConfigEditor"));

export function StackNew() {
  const [name, setName] = useState("");
  const [compose, setCompose] = useState("");
  const [environment, setEnvironment] = useState("");
  const [registryHost, setRegistryHost] = useState("");
  const navigate = useNavigate();
  const client = useQueryClient();
  const saved = useRef(false);
  const stacks = useQuery({ queryKey: ["stacks"], queryFn: () => call(api.listStacks()) });
  const taken = stacks.data?.some((stack) => stack.name === name);
  const valid = validStackName(name);
  const error = !name ? undefined : !valid
    ? "Start with a letter or digit. Use up to 63 letters, digits, dots, dashes or underscores."
    : taken ? "This stack already exists. Choose another name." : undefined;
  const dirty = Boolean(name || compose || environment || registryHost);
  const blocker = useBlocker(() => dirty && !saved.current);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!saved.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const env = parseEnvironment(environment);
  const deploy = useMutation({
    mutationFn: () => call(api.createStack(name, { compose, environment: env.payload, registry_host: registryHost })),
    onSuccess: () => {
      for (const key of ["stacks", "stack", "services", "deploys"]) {
        client.invalidateQueries({ queryKey: [key] });
      }
    },
  });
  const ready = valid && !taken && !env.issues.length && Boolean(compose.trim()) && !deploy.isPending;

  return (
    <>
      <Breadcrumbs section="Stacks" current="Create stack" />
      <h1>Create stack</h1>
      <form className="compose stack-create" aria-busy={deploy.isPending} onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        deploy.mutate(undefined, {
          onSuccess: (stack) => {
            saved.current = true;
            navigate(`/stacks/${encodeURIComponent(stack.name)}`, { replace: true });
          },
        });
      }}>
        <div className="form">
          <TextField label="Stack name" value={name} onChange={setName} placeholder="shop"
            autoFocus required disabled={deploy.isPending} error={error} />
        </div>
        <div inert={deploy.isPending}>
          <Suspense fallback={<p role="status">Loading Compose editor…</p>}>
            <ConfigEditor initial={compose} onChange={setCompose} tools />
            <ConfigEditor initial={environment} onChange={setEnvironment} tools environment={env} placeholder="KEY=value" />
          </Suspense>
          <RegistrySelect value={registryHost} onChange={setRegistryHost} />
        </div>
        {deploy.isError && <p className="error" role="alert">{deploy.error.message}</p>}
        <div className="stack-submit">
          <LinkButton variant="text" to="/stacks">Cancel</LinkButton>
          <Button type="submit" disabled={!ready}>{deploy.isPending ? "Deploying…" : "Deploy stack"}</Button>
        </div>
      </form>
      {blocker.state === "blocked" && (
        <Dialog headline="Leave this page?" onDismiss={blocker.reset} actions={<>
          <Button variant="text" onClick={blocker.reset}>Stay</Button>
          <Button variant="text" onClick={blocker.proceed}>Leave</Button>
        </>}>
          {deploy.isPending ? "Deployment may continue after you leave." : "Your unsaved stack configuration will be lost."}
        </Dialog>
      )}
    </>
  );
}
