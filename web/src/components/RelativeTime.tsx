import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatTime } from "../format";

export function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function RelativeTime({ value, now, updated }: { value?: string | null; now: number; updated?: boolean }) {
  if (!value) return <span className="stack-unknown">Unknown</span>;
  const minutes = Math.floor((now - Date.parse(value)) / 60_000);
  const relative = minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago`
    : minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
  return (
    <StackHint label={updated ? `Updated ${relative}` : relative}>
      <time dateTime={value}>{formatTime(value)}</time>
    </StackHint>
  );
}

export function StackHint({ label, children }: { label: ReactNode; children: ReactNode }) {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);

  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const hide = () => tip.current?.hidePopover();
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [open]);

  function show(button: HTMLButtonElement) {
    const popup = tip.current!;
    const anchor = button.getBoundingClientRect();
    popup.showPopover();
    const left = anchor.left + (anchor.width - popup.offsetWidth) / 2;
    popup.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - popup.offsetWidth - 8))}px`;
    popup.style.top = `${anchor.top >= popup.offsetHeight + 8 ? anchor.top - popup.offsetHeight : anchor.bottom}px`;
  }

  return (
    <span onPointerLeave={(event) => {
      if (event.pointerType === "mouse") tip.current?.hidePopover();
    }}>
      <button type="button" className="stack-hint" aria-describedby={id}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show(event.currentTarget);
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
        }}
        onClick={(event) => show(event.currentTarget)}
        onBlur={() => tip.current?.hidePopover()}>
        {label}
      </button>
      <span ref={tip} id={id} role="tooltip" popover="auto" className="stack-tooltip"
        onToggle={(event) => setOpen(event.newState === "open")}>
        {children}
      </span>
    </span>
  );
}
