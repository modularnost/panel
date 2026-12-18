export function EmptyState({ label, filtered = false }: { label: string; filtered?: boolean }) {
  return <p className="muted empty-state" role="status">{filtered ? `No matching ${label}.` : `No ${label}.`}</p>;
}
