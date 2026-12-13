import "@material/web/select/outlined-select.js";
import "@material/web/select/select-option.js";
import { Children, Fragment, isValidElement, useEffect, useRef, type ReactNode } from "react";
import { Icon } from "./Icon";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "md-outlined-select": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        value?: string;
        disabled?: boolean;
        label?: string;
        required?: boolean;
        "menu-positioning"?: string;
      };
      "md-select-option": React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
        value?: string;
        selected?: boolean;
      };
    }
  }
}

type Choice = { value: string; label: string };

// choicesOf reads the <option> children a native <select> would take, so a
// screen does not care which implementation is behind Select.
export function choicesOf(children: ReactNode): Choice[] {
  return Children.toArray(children).flatMap((c): Choice[] => {
    if (!isValidElement<{ value?: string | number; children?: ReactNode }>(c)) return [];
    if (c.type === Fragment) return choicesOf(c.props.children);
    const label = Children.toArray(c.props.children).join("");
    return [{ value: String(c.props.value ?? label), label }];
  });
}

type Props = {
  variant?: "outlined" | "compact";
  value: string | number;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
  required?: boolean;
  "aria-label"?: string;
  children: ReactNode;
};

export function Select({ variant = "outlined", value, onChange, children, ...rest }: Props) {
  const ref = useRef<HTMLElement & { value: string }>(null);
  const current = String(value);
  const compact = variant === "compact";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const changed = () => onChange(el.value);
    const opening = () => el.toggleAttribute("data-open", true);
    const closing = () => el.toggleAttribute("data-open", false);
    el.addEventListener("opening", opening);
    el.addEventListener("closing", closing);
    el.addEventListener("change", changed);
    return () => {
      el.removeEventListener("opening", opening);
      el.removeEventListener("closing", closing);
      el.removeEventListener("change", changed);
    };
  }, [onChange]);

  return (
    // The popover menu opens above the page's scroll containers, which would clip it.
    <md-outlined-select ref={ref} value={current} menu-positioning="popover"
      className={compact ? "compact" : undefined}
      data-active={compact && current !== "" ? "true" : undefined} {...rest}>
      <span slot="trailing-icon" className="select-arrow">
        <Icon name={compact ? "keyboard_arrow_down" : "arrow_drop_down"} size={compact ? 18 : 24} />
      </span>
      {choicesOf(children).map((c) => (
        <md-select-option key={c.value} value={c.value} selected={c.value === current}>
          <div slot="headline">{c.label}</div>
          {c.value === current && <span slot="end" className="select-check"><Icon name="check" size={18} /></span>}
        </md-select-option>
      ))}
    </md-outlined-select>
  );
}
