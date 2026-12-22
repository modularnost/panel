import { useMe } from "../../auth";
import { useParams } from "react-router";
import { serviceContext, serviceTabs, useModules } from "../../modules";
import { UiPage } from "../../ui/UiPage";
import { useService } from "./Layout";

// A tab a module put on this service, told which service it is on.
export function ModuleTab() {
  const s = useService();
  const { name = "", "*": path = "" } = useParams();
  const modules = useModules();
  const me = useMe();
  if (modules.isPending || me.isPending) return <p>Loading…</p>;

  const page = serviceTabs(modules.data, me.data?.role, s).find((tab) => tab.module === name && tab.contribution.path === "/" + path)?.contribution;
  if (!page) return <p className="error">The module {name} has no tab at /{path}.</p>;
  return <UiPage module={name} path={page.path} context={serviceContext(s)} />;
}
