import { Link } from "react-router";
import { Icon } from "./Icon";

type Props = { section: "Stacks" | "Services"; stack?: string; current: string };

export function Breadcrumbs({ section, stack, current }: Props) {
  const root = stack ? "Stacks" : section;
  return (
    <nav className="breadcrumbs" aria-label="Breadcrumb">
      <Link to={root === "Stacks" ? "/stacks" : "/services"}>{root}</Link>
      {stack && (
        <>
          <Icon name="chevron_right" size={16} />
          <Link to={`/stacks/${encodeURIComponent(stack)}`}>{stack}</Link>
        </>
      )}
      <Icon name="chevron_right" size={16} />
      <span aria-current="page">{current}</span>
    </nav>
  );
}
