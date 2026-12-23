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
