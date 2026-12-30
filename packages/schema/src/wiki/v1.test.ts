import { describe, expect, test } from "vite-plus/test";
import { createValidator, testSchema } from "../test-utils";
import wikiV1Schema from "./v1.json" with { type: "json" };

testSchema("wiki", wikiV1Schema, { formats: true, discriminator: true });

describe("wiki v1 sourcePath pattern", () => {
  const validate = createValidator({ formats: true }).compile(wikiV1Schema);

  function wikiWithSourcePath(sourcePath: string) {
    return {
      apiVersion: "v1",
      type: "Wiki",
      name: "docs",
      spec: {
        title: "Docs",
        navigation: [{ type: "page", page: "intro", slug: "intro", sourcePath }],
      },
    };
  }

  test.each([
    "index",
    "docs/guides/installation",
    "User Guide/Getting Started",
    "a b",
    ".hidden",
    "..hidden",
    "...",
    "docs/a..b",
    "wiki/Übersicht",
  ])("accepts valid sourcePath %j", (sourcePath) => {
    expect(validate(wikiWithSourcePath(sourcePath))).toBe(true);
  });

  test.each([
    "/leading",
    "trailing/",
    "a//b",
    ".",
    "..",
    "./a",
    "../a",
    "a/.",
    "a/..",
    "a/../etc/passwd",
    "a\u2028/../etc/passwd",
    "a\u2029/../secret",
    "a\u2028//b",
    "a\u2028/",
    "a\u007fb",
    "a\nb",
    "a\\b",
    "a?b",
    "a#b",
    "a%2Fb",
    "a:b",
  ])("rejects invalid sourcePath %j", (sourcePath) => {
    expect(validate(wikiWithSourcePath(sourcePath))).toBe(false);
  });
});

describe("wiki v1 navigation depth", () => {
  const leaf = { type: "page", page: "intro", slug: "intro" };
  const nested = (levels: number, innermost: unknown[]) => {
    let children = innermost;
    for (let level = 0; level < levels; level++)
      children = [leaf, { type: "group", title: "Group", children }, leaf];
    return {
      apiVersion: "v1",
      type: "Wiki",
      name: "docs",
      spec: { title: "Docs", navigation: children },
    };
  };

  test.each([{}, { allErrors: true }])("admits 32 levels and no more with %j", (options) => {
    const validate = createValidator({ formats: true, ...options }).compile(wikiV1Schema);
    expect(validate(nested(32, []))).toBe(true);
    expect(validate(nested(32, [leaf]))).toBe(true);
    expect(validate(nested(32, [{ type: "group", title: "Group", children: "x" }]))).toBe(false);
    for (const wiki of [nested(33, []), nested(33, [leaf])]) {
      expect(validate(wiki)).toBe(false);
      expect(validate.errors?.map(({ instancePath }) => instancePath)).toContain(
        "/spec/navigation",
      );
    }
    // Following this many levels would exhaust the stack.
    expect(validate(nested(20_000, []))).toBe(false);
  });

  test("validates many containers in linear time", () => {
    const validate = createValidator({ formats: true }).compile(wikiV1Schema);
    const wiki = nested(0, Array(50_000).fill({ type: "group", title: "Group", children: [leaf] }));
    const start = performance.now();
    expect(validate(wiki)).toBe(true);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  test("counts tabs and dropdowns", () => {
    const validate = createValidator({ formats: true }).compile(wikiV1Schema);
    const wiki = (levels: number) => {
      const groups = nested(levels, []);
      const dropdown = { type: "dropdown", title: "D", children: groups.spec.navigation };
      const navigation = [{ type: "tab", title: "T", children: [dropdown] }];
      return { ...groups, spec: { ...groups.spec, navigation } };
    };
    expect(validate(wiki(30))).toBe(true);
    expect(validate(wiki(31))).toBe(false);
  });
});
