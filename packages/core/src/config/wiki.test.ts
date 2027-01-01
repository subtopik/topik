import { describe, expect, test } from "vite-plus/test";
import { parseWikiConfig } from "./wiki";

describe("parseWikiConfig", () => {
  test("parses minimal config", () => {
    const config = parseWikiConfig({ id: "docs", title: "Docs" });
    expect(config).toMatchObject({ id: "docs", title: "Docs" });
    expect(config.navigation).toBeUndefined();
  });

  test("parses optional and null descriptions", () => {
    expect(
      parseWikiConfig({ id: "docs", title: "Docs", description: "Documentation" }).description,
    ).toBe("Documentation");
    expect(
      parseWikiConfig({ id: "docs", title: "Docs", description: null }).description,
    ).toBeNull();
  });

  test("parses string and explicit page nodes", () => {
    const config = parseWikiConfig({
      id: "docs",
      title: "Documentation",
      navigation: ["getting-started", { type: "page", slug: "installation" }],
    });
    expect(config.navigation).toEqual(["getting-started", { type: "page", slug: "installation" }]);
  });

  test("parses the canonical tab, dropdown, group, page hierarchy", () => {
    const config = parseWikiConfig({
      id: "docs",
      title: "Documentation",
      navigation: [
        {
          type: "tab",
          title: "Documentation",
          slug: "docs",
          children: [
            {
              type: "dropdown",
              title: "Guides",
              slug: "guides",
              children: [
                {
                  type: "group",
                  title: "Runtime",
                  slug: "runtime",
                  children: ["overview"],
                },
              ],
            },
          ],
        },
      ],
    });
    expect(config.navigation).toHaveLength(1);
    expect(config.navigation).toEqual([
      {
        type: "tab",
        title: "Documentation",
        slug: "docs",
        children: [
          {
            type: "dropdown",
            title: "Guides",
            slug: "guides",
            children: [
              {
                type: "group",
                title: "Runtime",
                slug: "runtime",
                children: ["overview"],
              },
            ],
          },
        ],
      },
    ]);
  });

  test("parses external switcher entries and sidebar links", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          { type: "tab", title: "Docs", slug: "docs", children: [] },
          { type: "tab", title: "Blog", href: "https://example.com" },
        ],
      }),
    ).not.toThrow();
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [{ type: "link", title: "GitHub", href: "https://github.com" }],
      }),
    ).not.toThrow();
  });

  test("rejects mixed navigation surfaces at one level", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          { type: "tab", title: "Docs", slug: "docs", children: [] },
          { type: "group", title: "Guides", slug: "guides", children: [] },
        ],
      }),
    ).toThrow(
      "Navigation surfaces cannot be mixed at the same level: expected tab, found sidebar at navigation[1]",
    );
  });

  test("rejects tabs below the root", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          {
            type: "group",
            title: "Guides",
            slug: "guides",
            children: [{ type: "tab", title: "Nested", slug: "nested", children: [] }],
          },
        ],
      }),
    ).toThrow("Navigation tab nodes are not allowed at navigation[0].children[0]");
  });

  test("rejects tabs inside dropdowns", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          {
            type: "dropdown",
            title: "Docs",
            slug: "docs",
            children: [{ type: "tab", title: "Nested", slug: "nested", children: [] }],
          },
        ],
      }),
    ).toThrow("Navigation tab nodes are not allowed at navigation[0].children[0]");
  });

  test("accepts pathless tabs, dropdowns, and groups", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          {
            type: "tab",
            title: "Documentation",
            children: [
              {
                type: "dropdown",
                title: "Guides",
                children: [{ type: "group", title: "Getting Started", children: ["overview"] }],
              },
            ],
          },
        ],
      }),
    ).not.toThrow();
  });

  test.each(["tab", "dropdown", "group"] as const)("rejects an empty slug on %s nodes", (type) => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [{ type, title: "Empty", slug: "", children: [] }],
      }),
    ).toThrow();
  });

  test("rejects duplicate full routes, including index aliases", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          { type: "page", slug: "guides" },
          {
            type: "group",
            title: "Guides",
            slug: "guides",
            children: ["index"],
          },
        ],
      }),
    ).toThrow(
      "Navigation contains duplicate page route /guides: first defined at navigation[0], duplicated at navigation[1].children[0]",
    );
  });

  test("detects collisions through pathless switchers", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          { type: "tab", title: "Guides", children: ["overview"] },
          { type: "tab", title: "API", children: ["overview"] },
        ],
      }),
    ).toThrow("Navigation contains duplicate page route /overview");
  });

  test("rejects unsafe external links", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [{ type: "link", title: "XSS", href: "javascript:alert(1)" }],
      }),
    ).toThrow();
  });

  test.each([
    "https://",
    "http://",
    "https://[invalid",
    "https://accounts.example:x@other.example/",
    "https://user@other.example",
    "https://@other.example",
  ])("rejects malformed or credential-bearing external URL %s", (href) => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [{ type: "link", title: "Malformed", href }],
      }),
    ).toThrow("href must be a valid http or https URL");
  });

  test.each([
    ["page", [{ type: "page", slug: "intro", icon: "foo/bar" }]],
    ["group", [{ type: "group", title: "Guides", icon: "foo/bar", children: [] }]],
    ["tab", [{ type: "tab", title: "Docs", icon: "foo/bar", children: [] }]],
    ["dropdown", [{ type: "dropdown", title: "Docs", icon: "foo/bar", children: [] }]],
    ["link", [{ type: "link", title: "GitHub", icon: "foo/bar", href: "https://github.com" }]],
  ])("rejects schema-invalid icons on %s nodes", (_type, navigation) => {
    expect(() => parseWikiConfig({ id: "docs", title: "Docs", navigation })).toThrow(
      "Icons must be lowercase DNS-style names",
    );
  });

  test.each([
    "https://example.com/@handle",
    "https://example.com?to=a@b.example",
    "https://example.com:8443#a@b",
    "http://[::1]:80/",
  ])("accepts %s, whose host has no credentials", (href) => {
    for (const type of ["link", "tab", "dropdown"])
      expect(() =>
        parseWikiConfig({ id: "docs", title: "Docs", navigation: [{ type, title: "A", href }] }),
      ).not.toThrow();
  });

  test("rejects switchers that define both an internal slug and external href", () => {
    expect(() =>
      parseWikiConfig({
        id: "docs",
        title: "Docs",
        navigation: [
          {
            type: "tab",
            title: "Ambiguous",
            slug: "ambiguous",
            href: "https://example.com",
          },
        ],
      }),
    ).toThrow();
  });

  test("validates wiki identity and description limits", () => {
    expect(() => parseWikiConfig({ title: "Docs" })).toThrow();
    expect(() => parseWikiConfig({ id: "Not Valid", title: "Docs" })).toThrow();
    expect(() => parseWikiConfig({ id: "a".repeat(47), title: "Docs" })).toThrow(
      "Wiki id must be 46 characters or fewer",
    );
    expect(() =>
      parseWikiConfig({ id: "docs", title: "Docs", description: "a".repeat(1025) }),
    ).toThrow();
  });
});

describe("navigation depth", () => {
  const nested = (levels: number) => {
    let node: unknown = "start";
    for (let level = 0; level < levels; level++)
      node = { type: "group", title: "Group", children: [node] };
    return { id: "docs", title: "Docs", navigation: [node] };
  };

  test("accepts 32 levels and rejects more with a schema error", () => {
    expect(() => parseWikiConfig(nested(32))).not.toThrow();
    for (const levels of [33, 20_000])
      expect(() => parseWikiConfig(nested(levels))).toThrow(
        expect.objectContaining({
          issues: [expect.objectContaining({ code: "custom", path: ["navigation"] })],
        }),
      );
  });

  test("counts the children a group leaves out", () => {
    let node: unknown = { type: "group", title: "Last" };
    for (let level = 0; level < 31; level++)
      node = { type: "group", title: "Group", children: [node] };
    const config = parseWikiConfig({ id: "docs", title: "Docs", navigation: [node] });
    expect(parseWikiConfig(config)).toEqual(config);
    const deeper = { type: "group", title: "Group", children: [node] };
    expect(() => parseWikiConfig({ id: "docs", title: "Docs", navigation: [deeper] })).toThrow(
      "Navigation must not nest more than 32 levels",
    );
  });

  /** A group without a title inside `levels - 1` valid groups. */
  const untitled = (levels: number) => {
    let node: unknown = { type: "group", children: ["start"] };
    for (let level = 1; level < levels; level++)
      node = { type: "group", title: "Group", children: [node] };
    return { id: "docs", title: "Docs", navigation: [node] };
  };
  const failure = (config: unknown): Error => {
    try {
      parseWikiConfig(config);
    } catch (error) {
      return error as Error;
    }
    throw new Error("The configuration was accepted");
  };

  test("describes a mistake in the innermost group briefly", () => {
    // Checked at 8 levels first: at 32, a message that doubles with each level never finishes.
    expect(failure(untitled(8)).message.length).toBeLessThan(200_000);
    const started = performance.now();
    const { message } = failure(untitled(32));
    expect(performance.now() - started).toBeLessThan(2_500);
    expect(message.length).toBeLessThan(2_000_000);
    expect(message).toContain('"title"');
  });

  // The compiler reports the path of the first issue as the field.
  test.each([
    ["a missing title", { type: "group" }, "invalid_union", []],
    ["an unknown field", { type: "page", slug: "a", extra: 1 }, "unrecognized_keys", []],
    ["an unknown type", { type: "section", title: "A" }, "invalid_union", []],
    ["an invalid page path", "Not Valid", "invalid_format", []],
    ["an invalid slug", { type: "page", slug: "Not Valid" }, "invalid_format", ["slug"]],
    ["an invalid tab link", { type: "tab", title: "A", href: "x" }, "invalid_union", []],
    ["an invalid link", { type: "link", title: "A", href: "x" }, "custom", ["href"]],
    [
      "a tab with a slug and a link",
      { type: "tab", title: "A", slug: "a", href: "https://example.com" },
      "invalid_union",
      [],
    ],
  ])("reports %s with a stable code and path", (_case, node, code, path) => {
    expect(failure({ id: "docs", title: "Docs", navigation: [node] })).toMatchObject({
      issues: [{ code, path: ["navigation", 0, ...path] }],
    });
  });
});
