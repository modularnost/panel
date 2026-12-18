import type { ReactNode, Ref } from "react";
import "./ListTools.css";

type Control = {
  inputRef?: Ref<HTMLInputElement>;
  errorId?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
};

export function ListTools({ label, value, onChange, inputRef, errorId, children }: Control & { children?: ReactNode }) {
  return (
    <div className="list-tools" role="search" aria-label={label}>
      <label className="list-search">
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="10" cy="10" r="7" />
          <path d="m15 15 6 6" />
        </svg>
        <input ref={inputRef} aria-invalid={errorId ? true : undefined} aria-describedby={errorId}
          type="search" aria-label={label} placeholder={label} value={value}
          onChange={(event) => onChange(event.target.value)} />
      </label>
      {children}
    </div>
  );
}
