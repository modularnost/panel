import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import type { Service } from "../api/generated";
import { Dashboard } from "./Dashboard";

function renderOverview(client: QueryClient) {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter><Dashboard /></MemoryRouter>
    </QueryClientProvider>,
  );
}

test("Overview links admins to the stack creation form", () => {
  const client = new QueryClient();
  client.setQueryData(["me"], { role: "admin" });
  expect(renderOverview(client)).toContain('href="/stacks/actions/create"');
  client.setQueryData(["me"], { role: "viewer" });
  expect(renderOverview(client)).not.toContain("Deploy stack");
});

test("Overview reports the full affected count when the summary is limited", () => {
  const client = new QueryClient();
  client.setQueryData(["services"], Array.from({ length: 7 }, (_, i) => ({
    id: String(i), name: "api-" + i, desired: 2, running: 0,
  })));
  const html = renderOverview(client);
  expect(html).toContain("Needs attention (7)");
  expect(html).toContain("2 more affected");
  expect(html.match(/Logs for api-/g)).toHaveLength(5);
});

test("Overview exposes used capacity and distinguishes zero from unavailable", () => {
  const client = new QueryClient();
  client.setQueryData(["node-usage"], [{
    id: "n", name: "manager", status: "ready", availability: "active",
    memory_total: 2048, memory_available: 1024, disk_total: 1024, disk_available: 1024,
  }]);
  const html = renderOverview(client);
  expect(html).toContain("1.0 KiB / 2.0 KiB used");
  expect(html).toContain("0 B / 1.0 KiB used");
  expect(html).toContain("Unavailable");
  expect(html).toContain("50%");
});

test("Overview hides healthy summaries and shows the active count when a node drains", () => {
  const client = new QueryClient();
  const node = { id: "n", name: "worker", status: "ready", availability: "active" };
  client.setQueryData(["node-usage"], [node]);
  client.setQueryData(["services"], [{ id: "s", name: "api", desired: 1, running: 1 }]);
  client.setQueryData(["deploys", "overview"], []);
  const html = renderOverview(client);
  expect(html).not.toContain("No services are missing replicas");
  expect(html).not.toContain("1 of 1 active");
  client.setQueryData(["node-usage"], [{ ...node, availability: "drain" }]);
  expect(renderOverview(client)).toContain("0 of 1 active");
});

test("Overview calls out recent failures even with all replicas running", () => {
  const client = new QueryClient();
  client.setQueryData(["services"], [{ id: "s", name: "api", desired: 1, running: 1 }]);
  client.setQueryData(["node-usage"], []);
  client.setQueryData(["deploys", "overview"], [{ id: "d", service: "api", status: "failed" }]);
  const html = renderOverview(client);
  expect(html).toContain("Recent deploy failures");
  expect(html).not.toContain("No services are missing replicas");
});

test("Overview marks completed migrations and alerts on unsuccessful ones", () => {
  const client = new QueryClient();
  const migration: Service = {
    id: "successful", name: "successful_migration", image: "migration:v1",
    mode: "replicated", desired: 1, running: 0, healthy: false, completed: true,
  };
  client.setQueryData(["services"], [
    migration,
    { ...migration, id: "failed", name: "failed_migration", completed: undefined },
  ]);

  const html = renderOverview(client);
  expect(html).toContain('class="chip ok"><svg');
  expect(html).toContain('class="chip bad"><svg');
  expect(html).toContain("Completed</span>");
  expect(html).toContain("0 / 1 replicas</span>");
  expect(html).toContain('aria-label="Logs for failed_migration"');
  expect(html).not.toContain('aria-label="Logs for successful_migration"');
});
