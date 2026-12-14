import { describe, expect, it } from "vitest";
import { filterPorts, portRows, validPort } from "./portRows";

describe("firewall inventory", () => {
  const web = { port: 443, proto: "tcp", service: "proxy", service_id: "one", open: true };
  const rows = portRows({
    published_available: true,
    allowed: [
      { port: 443, proto: "tcp", fixed: true, note: "Traefik" },
      { port: 80, proto: "tcp", fixed: true, note: "" },
    ],
    published: [web, web, { ...web, service: "app", service_id: "two" },
      { ...web, proto: "udp", open: false }],
  });

  it("keeps rules without publications, combines services and separates protocols", () => {
    expect(rows.map(r => [r.port, r.proto, r.allowed])).toEqual([
      [80, "tcp", true], [443, "tcp", true], [443, "udp", false],
    ]);
    expect([...rows[1].services]).toEqual([["proxy", "one"], ["app", "two"]]);
    expect(rows[1].fixed).toBe(true);
  });

  it("never treats unavailable service data as an unused rule", () => {
    expect(filterPorts(rows, "", "unused", false)).toEqual([]);
    expect(filterPorts(rows, "", "unused", true)).toEqual([rows[0]]);
  });

  it("combines search and rule filters", () => {
    for (const q of [" APP ", "traefik", "443/TCP"]) {
      expect(filterPorts(rows, q, "allowed", true)).toEqual([rows[1]]);
    }
    expect(filterPorts(rows, "443", "blocked", true)).toEqual([rows[2]]);
  });

  it("requires a decimal port in range", () => {
    for (const value of ["", "0", "65536", "1.5", "1e2", "-1"]) expect(validPort(value)).toBe(false);
    for (const value of ["1", "65535"]) expect(validPort(value)).toBe(true);
  });
});
