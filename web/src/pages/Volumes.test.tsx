import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import type { Node, Service, Volume } from "../api/generated";
import { VolumeDetailView, eligibleServices, deleteBlockReason, volumePathError } from "./VolumeDetail";
import { VolumesView, filterVolumes } from "./Volumes";

const nodesFixture: Node[] = [
  { id: "node1", hostname: "swarm-mgr", role: "manager", status: "ready", availability: "active", leader: true, firewall: "applied", engine: "28.5.2", os: "linux" },
  { id: "node2", hostname: "swarm-w1", role: "worker", status: "ready", availability: "active", leader: false, firewall: "applied", engine: "28.5.2", os: "linux" },
];

const servicesFixture: Service[] = [
  { id: "svc-db", name: "app_db", image: "postgres:17", mode: "replicated", desired: 1, running: 1, healthy: true },
  { id: "svc-global", name: "node_exporter", image: "prom/node-exporter", mode: "global", desired: 2, running: 2, healthy: true },
];

const volumesFixture: Volume[] = [
  { name: "db_data", driver: "local", node: "node1", services: ["app_db"], created_at: "2026-11-26T00:00:00Z" },
  { name: "scratch", driver: "local", node: "node2", services: [] },
];

test("volumes view renders name, driver, node, service links, filters, and create dialog", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <VolumesView
        volumes={[...volumesFixture, { ...volumesFixture[0], name: "shared", services: ["app_db", "node_exporter", "third", "fourth"] }]}
        nodes={nodesFixture}
        services={servicesFixture}
        unavailableNodes={["swarm-w2"]}
        admin
        loading={false}
        search=""
        onSearch={() => {}}
        nodeFilter=""
        onNodeFilter={() => {}}
        createOpen
        onOpenCreate={() => {}}
        onCloseCreate={() => {}}
        createNode="node1"
        onCreateNode={() => {}}
        createName=""
        onCreateName={() => {}}
        creating={false}
        onCreate={() => {}}
        usage="" onUsage={() => {}} retry={() => {}} retrying={false}
      />
    </MemoryRouter>,
  );

  expect(html).toContain("db_data");
  expect(html).toContain("scratch");
  expect(html).toContain("swarm-mgr");
  expect(html).toContain("swarm-w1");
  expect(html).toContain('href="/services/svc-db"');
  expect(html).toContain('href="/services/svc-global"');
  const more = html.match(/<a [^>]*>\+2<\/a>/)?.[0];
  expect(more).toContain('href="/volumes/node1/shared"');
  expect(more).toContain('aria-label="Show 2 more services using shared on swarm-mgr"');
  expect(html).not.toContain("third");
  expect(html).toContain("No services");
  expect(html).not.toContain("Delete");
  expect(html).toContain("Local volumes unavailable on swarm-w2.");
  expect(html).toContain("<md-dialog");
  expect(html).toContain("Create volume");
});

test("filterVolumes filters by node and consumer name", () => {
  const names = new Map(nodesFixture.map((n) => [n.id, n.hostname]));
  expect(filterVolumes(volumesFixture, "node2", "", names).map((v) => v.name)).toEqual(["scratch"]);
  expect(filterVolumes(volumesFixture, "", "app_db", names).map((v) => v.name)).toEqual(["db_data"]);
  expect(filterVolumes(volumesFixture, "", "", names, "none")).toEqual([volumesFixture[1]]);
  expect(filterVolumes(volumesFixture, "node1", "db", names, "attached")).toEqual([volumesFixture[0]]);
  expect(deleteBlockReason(volumesFixture[1])).toBeUndefined();
});

test("volume detail excludes global services from attach options and blocks in-use delete", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <VolumeDetailView
        volume={{ ...volumesFixture[0], mounts: [
          { id: "svc-db", service: "app_db", stack: "app", target: "/data", read_only: false },
          { id: "svc-db", service: "app_db", stack: "app", target: "/backup", read_only: true },
        ] }}
        nodeHostname="swarm-mgr"
        admin
        deleting={false}
        onDelete={() => {}}
      />
    </MemoryRouter>,
  );

  expect(html).toContain("app_db");
  expect(eligibleServices(servicesFixture)).toEqual([servicesFixture[0]]);
  expect(html).toContain("/services/svc-db/volumes");
  expect(html).toContain("/stacks/app");
  expect(html).toContain("/backup");
  expect(html).toContain("Read-only");
  expect(html).toContain("Read-write");
  expect(html).not.toContain("Container path*");
  expect(html).toContain("In use by app_db. Remove or update those services before deleting.");
});

test("volume detail hides admin actions and promotes the stack label", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <VolumeDetailView
        volume={{ ...volumesFixture[1], labels: { "com.docker.stack.namespace": "demo", owner: "ops" } }}
        nodeHostname="swarm-w1" admin={false} deleting={false} onDelete={() => {}}
      />
    </MemoryRouter>,
  );
  expect(html).toContain("/stacks/demo");
  expect(html).toContain("ops");
  expect(html).not.toContain("com.docker.stack.namespace");
  expect(html).not.toContain("Delete volume");
  expect(html).not.toContain("Attach to service");
  expect(html).toContain("No Swarm services");
});

test("mount path guidance covers invalid paths without rejecting hidden directories", () => {
  for (const target of ["/", "data", "/data/", "/data//db", "/../db", "/a:b", "/./db", "/a\\b", "/" + "a".repeat(4096)]) {
    expect(volumePathError(target)).toBeTruthy();
  }
  expect(volumePathError("/data/.cache")).toBeUndefined();
  expect(volumePathError("")).toBeUndefined();
});
