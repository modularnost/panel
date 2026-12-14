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

function positionHint(button: HTMLButtonElement, popup: HTMLSpanElement) {
  const anchor = button.getBoundingClientRect();
  const left = anchor.left + (anchor.width - popup.offsetWidth) / 2;
  popup.style.left = `${Math.max(8, Math.min(left, document.documentElement.clientWidth - popup.offsetWidth - 8))}px`;
  popup.style.top = `${anchor.top >= popup.offsetHeight + 8 ? anchor.top - popup.offsetHeight : anchor.bottom}px`;
}

export function StackHint({ label, children }: { label: ReactNode; children: ReactNode }) {
  const id = useId();
  const tip = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const button = trigger.current;
      const popup = tip.current;
      if (!popup?.matches(":popover-open")) return;
      // Tab can scroll a focused table header after its popover opens.
      if (button?.matches(":focus-visible")) {
        const rect = button.getBoundingClientRect();
        const clip = button.closest(".table")?.getBoundingClientRect();
        if (rect.bottom > 0 && rect.top < innerHeight && rect.right > (clip?.left ?? 0) && rect.left < (clip?.right ?? innerWidth)) {
          positionHint(button, popup);
          return;
        }
      }
      popup.hidePopover();
    };
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open]);

  function show(button: HTMLButtonElement) {
    const popup = tip.current!;
    popup.showPopover();
    positionHint(button, popup);
  }

  return (
    <span onPointerLeave={(event) => {
      if (event.pointerType === "mouse" && !trigger.current?.matches(":focus-visible")) tip.current?.hidePopover();
    }}>
      <button ref={trigger} type="button" className="stack-hint" aria-describedby={id}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") show(event.currentTarget);
        }}
        onFocus={(event) => {
          const button = event.currentTarget;
          if (!button.matches(":focus-visible")) return;
          // Finish scrolling the table before measuring the anchor and listening for scroll.
          button.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          requestAnimationFrame(() => {
            if (button.matches(":focus-visible")) show(button);
          });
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
