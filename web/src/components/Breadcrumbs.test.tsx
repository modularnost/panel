import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { Breadcrumbs } from "./Breadcrumbs";

test("service opened from a stack links back to that stack", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <Breadcrumbs section="Services" stack="shop" current="shop_web" />
    </MemoryRouter>,
  );
  expect(html).toContain('href="/stacks"');
  expect(html).toContain('href="/stacks/shop"');
  expect(html).toContain('aria-current="page">shop_web');
  expect(html).not.toContain('href="/services"');
});

test("direct service links return to Services", () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <Breadcrumbs section="Services" current="shop_web" />
    </MemoryRouter>,
  );
  expect(html).toContain('href="/services"');
  expect(html).not.toContain('href="/stacks"');
});
