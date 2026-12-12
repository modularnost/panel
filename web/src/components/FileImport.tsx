import { useRef, useState } from "react";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { useDialogs } from "./Dialogs";

type Props = { accept: string; label: string; current: string; onImport: (text: string) => void };

export function FileImport({ accept, label, current, onImport }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const dialogs = useDialogs();

  async function load(file: File) {
    setError("");
    if (file.size > 1024 * 1024) return setError("Choose a text file up to 1 MB.");
    try {
      const text = await file.text();
      if (!text.trim() || text.includes("\0")) return setError("Choose a non-empty text file.");
      if (current && !await dialogs.confirm({
        title: "Replace current contents?", message: `Importing ${file.name} replaces the text in this field.`, action: "Replace",
      })) return;
      onImport(text);
    } catch {
      setError("Could not read the file.");
    }
  }

  return (
    <>
      <input hidden ref={input} type="file" accept={accept} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void load(file);
      }} />
      <Button type="button" variant="icon" aria-label={label} onClick={() => input.current?.click()}>
        <Icon name="folder_open" size={22} />
      </Button>
      {error && <span className="error" role="alert">{error}</span>}
    </>
  );
}
