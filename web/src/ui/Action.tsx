import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { modulePath } from "../modules";
import { useState } from "react";
import { api, call } from "../api/client";
import { Button } from "../components/Button";
import { useDialogs } from "../components/Dialogs";
import { Select } from "../components/Select";
import { Switch } from "../components/Switch";
import { TextField } from "../components/TextField";
import { type Block, formDefaults, formFields, formPayload, strings } from "./document";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

// Only successful actions can request a refresh or a module-local route.
function useAction(module: string, page: string, action: string) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    gcTime: 0,
    mutationFn: (values: ReturnType<typeof formPayload>) => call(api.runModuleAction(module, { page, action, values })),
    onSuccess: (result) => {
      if (result.error) return;
      if (result.refresh) void queryClient.invalidateQueries({ queryKey: ["ui", module, page] });
      if (result.navigate) void navigate(modulePath(module, result.navigate.path));
    },
  });
}

function Result({ run }: { run: ReturnType<typeof useAction> }) {
  if (run.isError) return <p className="error">{run.error.message}</p>;
  if (run.data?.error) return <p role="alert" className="error">{run.data.error.message || "Check the highlighted fields."}</p>;
  if (run.isSuccess) return <p className="muted">{run.data.message || "Done."}</p>;
  return null;
}

// askFirst is the panel's own dialog for a block that carries a question.
function useAskFirst(block: Block) {
  const { confirm } = useDialogs();
  const question = str(block.confirm);
  return async () =>
    !question || (await confirm({ title: question, message: "", action: str(block.label) || "Confirm", danger: block.tone === "danger" }));
}

export function ButtonBlock({ block, module, page }: { block: Block; module: string; page: string }) {
  const run = useAction(module, page, str(block.action));
  const askFirst = useAskFirst(block);
  return (
    <div>
      <Button
        variant={block.tone === "danger" ? "danger" : "tonal"}
        disabled={run.isPending}
        onClick={async () => (await askFirst()) && run.mutate(strings(block.values))}
      >
        {str(block.label)}
      </Button>
      <Result run={run} />
    </div>
  );
}

export function FormBlock({ block, module, page }: { block: Block; module: string; page: string }) {
  const fields = formFields(block.fields);
  const [values, setValues] = useState(() => formDefaults(fields));
  const run = useAction(module, page, str(block.action));
  const askFirst = useAskFirst(block);
  const set = (name: string, value: string | string[]) => setValues((prev) => ({ ...prev, [name]: value }));

  return (
    <form
      className="ui-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await askFirst()) {
          run.mutate(formPayload(fields, values));
          for (const field of fields) if (field.type === "password") set(field.name, "");
        }
      }}
    >
      {fields.map((f) => {
        const value = values[f.name];
        const error = run.data?.error?.fields?.[f.name];
        return (
          <div key={f.name}>
            {f.type === "multiselect" ? (
              <label>{f.label}
                <select multiple value={value} onChange={(e) => set(f.name, Array.from(e.target.selectedOptions, o => o.value))}>
                  {f.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>
            ) : f.type === "textarea" ? (
              <label>{f.label}<textarea value={value} onChange={e => set(f.name, e.target.value)} /></label>
            ) : f.type === "password" || f.type === "number" ? (
              <label>{f.label}<input type={f.type} autoComplete={f.type === "password" ? "new-password" : undefined}
                step={f.type === "number" ? "any" : undefined} value={value} onChange={e => set(f.name, e.target.value)} /></label>
            ) : f.type === "switch" ? (
              <Switch label={f.label} checked={values[f.name] === "true"} onChange={(on) => set(f.name, String(on))} />
            ) : f.type === "select" ? (
              <Select label={f.label} value={String(value)} onChange={(v) => set(f.name, v)}>
                {f.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            ) : (
              <TextField label={f.label} value={String(value)} onChange={(v) => set(f.name, v)} />
            )}
            {typeof error === "string" && <span role="alert" className="error">{error}</span>}
          </div>
        );
      })}
      <Button disabled={run.isPending}>{str(block.submit) || "Send"}</Button>
      <Result run={run} />
    </form>
  );
}
