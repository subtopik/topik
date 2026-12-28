import { parseWikiConfig } from "@topik/core";
import { describe, expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { convertMintlifyNavigation } from "./navigation";

const pages = new Set(["index", "quickstart", "guides/setup", "guides/deploy", "api/users"]);

describe("convertMintlifyNavigation", () => {
  test("converts docs.json groups and nested groups to a sidebar", () => {
    const result = convertMintlifyNavigation(
      "docs.json",
      {
        $schema: "https://mintlify.com/docs.json",
        name: "Acme Docs",
        description: "Acme: product docs",
        navigation: {
          groups: [
            { group: "Get started", pages: ["index", "quickstart"] },
            {
              group: "Guides",
              expanded: true,
              pages: [
                "guides/setup",
                { group: "Shipping", hidden: false, pages: ["guides/deploy"] },
              ],
            },
          ],
        },
      },
      pages,
    );
    expect(result.warnings).toEqual([]);
    expect(result.yaml).toBe(
      [
        "id: acme-docs",
        "title: Acme Docs",
        'description: "Acme: product docs"',
        "navigation:",
        "  - type: group",
        "    title: Get started",
        "    children:",
        "      - index",
        "      - quickstart",
        "  - type: group",
        "    title: Guides",
        "    expanded: true",
        "    children:",
        "      - guides/setup",
        "      - type: group",
        "        title: Shipping",
        "        hidden: false",
        "        children:",
        "          - guides/deploy",
        "",
      ].join("\n"),
    );
  });

  test("converts tabs, dropdowns and external tabs", () => {
    const result = convertMintlifyNavigation(
      "docs.json",
      {
        name: "Acme",
        navigation: {
          tabs: [
            { tab: "Guides", pages: ["index", "quickstart"] },
            {
              tab: "Reference",
              dropdowns: [{ dropdown: "REST", groups: [{ group: "Users", pages: ["api/users"] }] }],
            },
            { tab: "Blog", href: "https://example.com/blog" },
          ],
        },
      },
      pages,
    );
    expect(result.warnings).toEqual([]);
    expect(result.yaml).toBe(
      [
        "id: acme",
        "title: Acme",
        "navigation:",
        "  - type: tab",
        "    title: Guides",
        "    children:",
        "      - index",
        "      - quickstart",
        "  - type: tab",
        "    title: Reference",
        "    children:",
        "      - type: dropdown",
        "        title: REST",
        "        children:",
        "          - type: group",
        "            title: Users",
        "            children:",
        "              - api/users",
        "  - type: tab",
        "    title: Blog",
        '    href: "https://example.com/blog"',
        "",
      ].join("\n"),
    );
  });

  test("converts legacy mint.json groups and reports legacy tabs and anchors", () => {
    const result = convertMintlifyNavigation(
      "mint.json",
      {
        name: "Legacy",
        navigation: [{ group: "Start", icon: "rocket", pages: ["index"] }],
        tabs: [{ name: "API", url: "api" }],
        anchors: [{ name: "Blog", url: "https://example.com" }],
      },
      pages,
    );
    expect(result.yaml).toContain(
      "  - type: group\n    title: Start\n    children:\n      - index\n",
    );
    expect(result.warnings).toEqual([
      "navigation[0].icon: icons are dropped",
      "tabs: has no Topik equivalent; not converted, and their groups stay in the sidebar",
      "anchors: has no Topik equivalent; not converted, and their groups stay in the sidebar",
    ]);
  });

  test("reports entries without a direct Topik equivalent instead of guessing", () => {
    const result = convertMintlifyNavigation(
      "docs.json",
      {
        name: "Acme",
        navigation: {
          groups: [
            {
              group: "Start",
              tag: "NEW",
              pages: ["index", "Missing_Case", "missing", "/quickstart", "index", 3],
            },
          ],
          anchors: [{ anchor: "Blog", href: "https://example.com" }],
          versions: [{ version: "v1", pages: ["guides/setup"] }],
          tabs: [{ tab: "Mixed", pages: ["guides/deploy"] }],
          global: { anchors: [] },
        },
      },
      pages,
    );
    expect(result.yaml).toContain("      - index\n      - quickstart\n");
    expect(result.yaml).not.toContain("guides/");
    expect(result.warnings).toEqual([
      "navigation.groups[0].tag: has no Topik equivalent; not converted",
      'navigation.groups[0].pages[1]: page "Missing_Case" is not a lowercase Topik page path (letters, digits and hyphens separated by /); not converted',
      'navigation.groups[0].pages[2]: page "missing" has no .md or .mdx file in the directory; not converted',
      'navigation.groups[0].pages[4]: page "index" repeats the route of navigation.groups[0].pages[0]; not converted',
      "navigation.groups[0].pages[5]: is not a page reference or a group; not converted",
      "navigation.anchors: has no Topik equivalent; not converted",
      "navigation.versions: has no Topik equivalent; not converted",
      "navigation.tabs: tabs cannot be mixed with groups and pages at one level; not converted",
      "navigation.global: has no Topik equivalent; not converted",
    ]);
  });

  test("a rejected surface claims no routes from the entries kept after it", () => {
    const result = convertMintlifyNavigation(
      "docs.json",
      {
        name: "Acme",
        navigation: {
          dropdowns: [
            {
              dropdown: "Docs",
              tabs: [{ tab: "Nested", pages: ["quickstart"] }],
              groups: [{ group: "Start", pages: ["quickstart"] }],
            },
          ],
          groups: [{ group: "Mixed", pages: ["index"] }],
          pages: ["index"],
        },
      },
      pages,
    );
    expect(result.warnings).toEqual([
      "navigation.dropdowns[0].tabs: tabs cannot appear here in Topik; not converted",
      "navigation.groups: groups and pages cannot be mixed with dropdowns at one level; not converted",
      "navigation.pages: groups and pages cannot be mixed with dropdowns at one level; not converted",
    ]);
    expect(result.yaml).toContain(
      "        title: Start\n        children:\n          - quickstart\n",
    );
  });

  test("writes no configuration without a usable site name", () => {
    expect(convertMintlifyNavigation("docs.json", { navigation: {} }, pages)).toEqual({
      warnings: ["name: a site name of 1 to 256 characters is required; no wiki.yaml written"],
    });
    expect(convertMintlifyNavigation("docs.json", { name: "文档" }, pages).yaml).toBeUndefined();
    expect(convertMintlifyNavigation("docs.json", [], pages).yaml).toBeUndefined();
  });

  test("quotes YAML scalars that would not read back as the same string", () => {
    const result = convertMintlifyNavigation(
      "docs.json",
      { name: "Yes", navigation: { groups: [{ group: "A: b #c", pages: [] }] } },
      pages,
    );
    expect(result.yaml).toBe(
      'id: "yes"\ntitle: "Yes"\nnavigation:\n  - type: group\n    title: "A: b #c"\n    children: []\n',
    );
  });

  describe("writes only what @topik/core accepts", () => {
    const convertTab = (href: string) => {
      const { yaml, warnings } = convertMintlifyNavigation(
        "docs.json",
        { name: "Acme", navigation: { tabs: [{ tab: "Blog", href }] } },
        pages,
      );
      const [tab] = parseWikiConfig(parse(yaml ?? "")).navigation ?? [];
      return { href: (tab as { href?: string } | undefined)?.href, warnings };
    };

    test.each([
      ["https://example.com/a%20b?q=%E6%97%A5&r=1#top", undefined],
      ["https://EXAMPLE.com:443/a/../b", undefined],
      ["https://[::1]:8080/a", undefined],
      ["https://example.com/日本語", "https://example.com/%E6%97%A5%E6%9C%AC%E8%AA%9E"],
      ["https://example.com/%20é?q=é#é", "https://example.com/%20%C3%A9?q=%C3%A9#%C3%A9"],
      ["https://例え.jp/", "https://xn--r8jz45g.jp/"],
      ["https://x.com/{id}", "https://x.com/%7Bid%7D"],
      ['https://x.com/"q', "https://x.com/%22q"],
    ])("keeps the link %s", (href, encoded) => {
      expect(convertTab(href)).toEqual({ href: encoded ?? href, warnings: [] });
      // Both spellings are the same address to a browser.
      expect(new URL(encoded ?? href).href).toBe(new URL(href).href);
    });

    test.each([
      "https://x.com/a|b",
      "https://x.com/?a[]=1",
      "https://x.com/%zz",
      "https://x.com/é%zz",
      "https://x.com/#a#b",
      "https://x.com:99999/",
      `https://x.com/${"é".repeat(400)}`,
      "/local",
    ])("reports and drops the link %s", (href) => {
      expect(convertTab(href)).toEqual({
        href: undefined,
        warnings: [
          "navigation.tabs[0].href: only external http(s) URLs of at most 2048 characters are converted, with characters such as | and [ percent-encoded",
        ],
      });
    });

    test("reports and drops page paths over 512 characters", () => {
      const longest = "a".repeat(512);
      const tooLong = "b".repeat(513);
      const { yaml, warnings } = convertMintlifyNavigation(
        "docs.json",
        { name: "Acme", navigation: { pages: [`/${longest}`, tooLong] } },
        new Set([longest, tooLong]),
      );
      expect(parseWikiConfig(parse(yaml ?? "")).navigation).toEqual([longest]);
      expect(warnings).toEqual([
        `navigation.pages[1]: page "${"b".repeat(80)}…" is longer than 512 characters; not converted`,
      ]);
    });

    /** `levels` nested groups with `pages` in the innermost one, as core counts levels. */
    const nested = (levels: number, pages: unknown[]) => {
      let group: Record<string, unknown> = { group: `Level ${levels}`, pages };
      for (let level = levels - 1; level > 0; level--)
        group = { group: `Level ${level}`, pages: [`page-${level}`, group] };
      return group;
    };
    const levelPages = new Set(Array.from({ length: 40 }, (_, index) => `page-${index + 1}`));
    const convert = (navigation: unknown) =>
      convertMintlifyNavigation("docs.json", { name: "Acme", navigation }, levelPages);

    test("groups nested 32 levels keep their pages", () => {
      const { yaml, warnings } = convert({ groups: [nested(32, ["page-32"])] });
      expect(warnings).toEqual([]);
      expect(yaml).toContain("- page-32\n");
      expect(() => parseWikiConfig(parse(yaml ?? ""))).not.toThrow();
    });

    test.each([
      ["with pages", ["page-33"]],
      ["without pages", []],
    ])("a 33rd nested group %s is left out with a warning", (_case, deepest) => {
      const { yaml, warnings } = convert({
        groups: [nested(32, ["page-32", { group: "Level 33", pages: deepest }])],
      });
      expect(warnings).toEqual([
        `navigation.groups[0]${".pages[1]".repeat(32)}: nesting deeper than 32 levels is not converted`,
      ]);
      expect(yaml).toContain("- page-32\n");
      expect(yaml).not.toContain("Level 33");
      expect(() => parseWikiConfig(parse(yaml ?? ""))).not.toThrow();
    });

    test("a tab counts as one level", () => {
      const tabs = (levels: number) => ({
        tabs: [{ tab: "Docs", groups: [nested(levels, [`page-${levels}`])] }],
      });
      const { yaml, warnings } = convert(tabs(31));
      expect(warnings).toEqual([]);
      expect(yaml).toContain("- page-31\n");
      expect(() => parseWikiConfig(parse(yaml ?? ""))).not.toThrow();
      expect(convert(tabs(32)).warnings).toEqual([
        expect.stringMatching(/: nesting deeper than 32 levels is not converted$/),
      ]);
    });

    test("titles, descriptions and nesting at their limits", () => {
      let group: Record<string, unknown> = { group: "Deepest", pages: ["index"] };
      for (let level = 0; level < 40; level++) group = { group: "\u0085\u2028: #", pages: [group] };
      const name = `Acme ${"é".repeat(251)}`;
      const { yaml, warnings } = convertMintlifyNavigation(
        "docs.json",
        {
          name,
          description: "\ud800\u007f\ufeff\n".repeat(256),
          navigation: { tabs: [{ tab: "t".repeat(256), groups: [group] }] },
        },
        pages,
      );
      expect(parseWikiConfig(parse(yaml ?? "")).title).toBe(name);
      expect(warnings).toEqual([
        expect.stringContaining("nesting deeper than 32 levels is not converted"),
      ]);
    });
  });
});
