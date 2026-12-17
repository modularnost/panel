import { useRef, useState } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

export function CreatedWebhook({ path, onDone }: { path: string; onDone: () => void }) {
  const url = new URL(path, window.location.origin).href;
  const input = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState("");

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setNotice("URL copied.");
    } catch {
      input.current?.focus();
      input.current?.select();
      setNotice("Clipboard unavailable. Copy the selected URL manually.");
    }
  }

  return (
    <Dialog headline="Webhook created" dismissible={false} onDismiss={onDone} actions={<>
      <Button variant="text" onClick={copy}>Copy URL</Button>
      <Button onClick={onDone}>Done</Button>
    </>}>
      <p>Save this URL before selecting Done. It is shown only once. Anyone with this URL can trigger a redeploy with a POST request.</p>
      <input ref={input} className="output webhook-url" aria-label="Webhook URL" autoComplete="off"
        value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
      <div role="status">{notice}</div>
    </Dialog>
  );
}
