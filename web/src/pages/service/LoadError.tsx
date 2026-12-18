import { Button } from "../../components/Button";

export function LoadError({ message, retry, busy }: {
  message: string;
  retry?: () => void;
  busy?: boolean;
}) {
  return <div role="alert" className="toolbar">
    <span className="error">{message}</span>
    {retry && <Button type="button" variant="text" disabled={busy} onClick={retry}>Retry</Button>}
  </div>;
}
