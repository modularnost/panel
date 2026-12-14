import { useEffect, useId, useRef, useState } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";

export function CopyResourceValue({ value, label, manualHint, onManual }: {
  value: string;
  label: string;
  manualHint: string;
  onManual?: () => void;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), 2000);
    return () => clearTimeout(timer);
  }, [status]);
  return <>
    <Button variant="icon" aria-label={label} title={label} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value);
        setStatus("copied");
      } catch {
        setStatus("manual");
        onManual?.();
      }
    }}>
      <Icon name={status === "copied" ? "check" : "content_copy"} size={18} />
    </Button>
    <span className="muted" role="status">{status === "copied" ? "Copied" : status === "manual" ? manualHint : ""}</span>
  </>;
}

export function ResourceID({ id, resource }: { id: string; resource: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <dd className="resource-id">
      <code className="mono" title={id}>{expanded || id.length <= 12 ? id : id.slice(0, 12) + "…"}</code>
      <CopyResourceValue value={id} label={`Copy full ${resource} ID`}
        manualHint="Select the full ID to copy it." onManual={() => setExpanded(true)} />
    </dd>
  );
}

type ActionProps = {
  label: string;
  action: string;
  disabled: boolean;
  onAction: (trigger: HTMLButtonElement | null) => void;
  description?: string;
  secondary?: { label: string; onAction: (trigger: HTMLButtonElement | null) => void };
};

export function ResourceActions({ label, action, disabled, onAction, description, secondary }: ActionProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useId();
  const reason = useId();
  return <>
    <button ref={trigger} type="button" className="btn icon" aria-label={label} popoverTarget={menu}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" />
      </svg>
    </button>
    <div id={menu} className="resource-actions" popover="auto">
      {secondary && <button type="button" className="btn text secondary" disabled={disabled}
        popoverTarget={menu} popoverTargetAction="hide" onClick={() => secondary.onAction(trigger.current)}>
        {secondary.label}
      </button>}
      <button type="button" className="btn text" disabled={disabled} aria-describedby={description ? reason : undefined}
        popoverTarget={menu} popoverTargetAction="hide" onClick={() => onAction(trigger.current)}>{action}</button>
      {description && <p id={reason} className="muted">{description}</p>}
    </div>
  </>;
}
