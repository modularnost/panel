import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { useEffect, useRef } from "react";
import { useMe } from "../auth";
import { modulePath } from "../modules";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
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
  const location = useLocation();
  const me = useMe();
  const scope = JSON.stringify([module, page, location.key, me.data?.username, me.data?.role]);
  const current = useRef<string | null>(scope);
  current.current = scope;
  useEffect(() => {
    current.current = scope;
    return () => { current.current = null; };
  }, [scope]);
  return useMutation({
    gcTime: 0,
    mutationFn: (input: { values: ReturnType<typeof formPayload>; endpoint?: string }) => call(api.runModuleAction(module, { page, action: input.endpoint ?? action, values: input.values })),
    onMutate: () => scope,
    onSuccess: (result, _input, submittedScope) => {
      if (result.error || current.current !== submittedScope) return;
      if (result.refresh) void queryClient.invalidateQueries({ queryKey: ["ui", module, page] });
      if (result.navigate) void navigate(modulePath(module, result.navigate.path, result.navigate.query));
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
        onClick={async () => (await askFirst()) && run.mutate({ values: strings(block.values) })}
      >
        {str(block.label)}
      </Button>
      <Result run={run} />
    </div>
  );
}

export function FormBlock({ block, module, page }: { block: Block; module: string; page: string }) {
  const fields = formFields(block.fields);
  const [edits, setValues] = useState<Record<string, string | string[]>>({});
  const values = { ...formDefaults(fields), ...edits };
  const run = useAction(module, page, str(block.action));
  const askFirst = useAskFirst(block);
  const submitting = useRef(false);
  const set = (name: string, value: string | string[]) => setValues((prev) => ({ ...prev, [name]: value }));

  return (
    <form
      className="ui-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (submitting.current) return;
        submitting.current = true;
        try {
          if (!(await askFirst())) return;
          const request = run.mutateAsync({ values: formPayload(fields, values) });
          for (const field of fields) if (field.type === "password") set(field.name, "");
          await request;
        } catch {
          return;
        } finally {
          submitting.current = false;
        }
      }}
    >
      {fields.map(f => <FieldControl key={f.name} f={f} values={values} set={set} error={run.data?.error?.fields?.[f.name]} />)}
      <Button disabled={run.isPending}>{str(block.submit) || "Send"}</Button>
      <Result run={run} />
    </form>
  );
}

function FieldControl({ f, values, set, error }: { f: ReturnType<typeof formFields>[number]; values: Record<string, string | string[]>; set: (name: string, value: string | string[]) => void; error?: string }) {
  const value = values[f.name] ?? "";
  const [search, setSearch] = useState("");
  const options = f.options.filter(o => o.label.toLowerCase().includes(search.toLowerCase()) || o.value.toLowerCase().includes(search.toLowerCase()));
  const label = f.label + (f.required ? " *" : "");
  return <div>
    {(f.type === "select" || f.type === "multiselect") && f.options.length > 10 && <div onKeyDownCapture={e => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); } }}><TextField label={`Search ${f.label}`} value={search} onChange={setSearch} /></div>}
    {f.type === "multiselect" ? (
      <fieldset><legend>{label}</legend>
        {options.map(o => <label key={o.value}><input type="checkbox" checked={Array.isArray(value) && value.includes(o.value)}
          onChange={e => set(f.name, e.target.checked ? [...(Array.isArray(value) ? value : []), o.value] : (Array.isArray(value) ? value : []).filter(v => v !== o.value))} />{o.label}</label>)}
      </fieldset>
    ) : f.type === "switch" ? (
      <Switch label={label} checked={value === "true"} onChange={on => set(f.name, String(on))} />
    ) : f.type === "select" ? (
      <Select label={label} value={String(value)} onChange={v => set(f.name, v)}>
        {[...new Map([...f.options.filter(o => o.value === value), ...options].map(o => [o.value, o])).values()].map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    ) : f.type === "password" ? (
      <label>{label}<input type="password" autoComplete="new-password" placeholder={f.placeholder} value={String(value)} onChange={e => set(f.name, e.target.value)} /></label>
    ) : f.type === "number" ? (
      <label>{label}<input type="number" step="any" placeholder={f.placeholder} value={String(value)} onChange={e => set(f.name, e.target.value)} /></label>
    ) : (
      <TextField label={label} type={f.type === "textarea" ? "textarea" : "text"}
        placeholder={f.placeholder}
        value={String(value)} onChange={v => set(f.name, v)} error={error} />
    )}
    {f.description && <span className="muted">{f.description}</span>}
    {error && f.type !== "text" && f.type !== "textarea" && <span role="alert" className="error">{error}</span>}
  </div>;
}

const ComposedContext = createContext<{
  field: (block: Block) => ReactNode;
  button: (block: Block) => ReactNode;
} | null>(null);

export function useComposedForm() {
  return useContext(ComposedContext);
}

export function ComposedForm({ block, module, page, children }: {
  block: Block; module: string; page: string; children: ReactNode;
}) {
  const blocks: Block[] = [];
  const actions: Block[] = [];
  function collect(items: unknown) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "form") continue;
      if (typeof item.name === "string" && ["text", "select", "switch", "number", "multiselect", "textarea", "password"].includes(item.type)) blocks.push(item as Block);
      if (item.type === "button") actions.push(item as Block);
      if (["group", "row", "collapse"].includes(item.type)) collect(item.children);
    }
  }
  collect(block.children);
  const fields = formFields(blocks);
  const [edits, setValues] = useState<Record<string, string | string[]>>({});
  const values = { ...formDefaults(fields), ...edits };
  const { confirm } = useDialogs();
  const submitting = useRef(false);
  const run = useAction(module, page, "");
  const set = (name: string, value: string | string[]) => setValues(prev => ({ ...prev, [name]: value }));
  const context = {
    field: (b: Block) => {
      const field = fields.find(f => f.name === b.name);
      return field ? <FieldControl f={field} values={values} set={set} error={run.data?.error?.fields?.[field.name]} /> : null;
    },
    button: (b: Block) => <Button variant={b.tone === "danger" ? "danger" : "tonal"} type="submit" disabled={run.isPending} value={String(actions.indexOf(b))}>{str(b.label)}</Button>,
  };
  return <ComposedContext.Provider value={context}>
    <form className="ui-form" onSubmit={async e => {
      e.preventDefault();
      const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
      const button = actions[submitter ? Number(submitter.value) : 0];
      if (!button || !str(button.action)) return;
      if (submitting.current) return;
      submitting.current = true;
      try {
        const question = str(button.confirm);
        if (question && !(await confirm({ title: question, message: "", action: str(button.label) || "Confirm", danger: button.tone === "danger" }))) return;
        const request = run.mutateAsync({ values: formPayload(fields, values), endpoint: str(button.action) });
        for (const field of fields) if (field.type === "password") set(field.name, "");
        await request;
      } catch {
        return;
      } finally {
        submitting.current = false;
      }
    }}>{children}<Result run={run} /></form>
  </ComposedContext.Provider>;
}
