import { describe, expect, test } from "vite-plus/test";
import { validateResourceContent, validateResourceGraph, validateResources } from "./validate";

const digest = "0".repeat(64);

const supportedResources = [
  {
    apiVersion: "v1",
    type: "Asset",
    name: `auto-v1-${"a".repeat(52)}`,
    spec: {
      uri: `blobs/${digest}`,
      integrity: `sha256:${digest}`,
      size: 7,
      mediaType: "image/png",
    },
  },
  {
    apiVersion: "v1",
    type: "Course",
    name: "course",
    spec: { title: "Course", slug: "course", modules: ["module"] },
  },
  {
    apiVersion: "v1",
    type: "CourseModule",
    name: "module",
    spec: { course: "course", title: "Module", slug: "module", pages: ["lesson"] },
  },
  {
    apiVersion: "v1",
    type: "CoursePage",
    name: "lesson",
    spec: {
      module: "module",
      title: "Lesson",
      slug: "lesson",
      content: { format: "topik", value: "# Lesson" },
    },
  },
  {
    apiVersion: "v1",
    type: "Guide",
    name: "guide",
    spec: {
      title: "Guide",
      slug: "guide",
      content: { format: "topik", value: "# Guide" },
    },
  },
  {
    apiVersion: "v1",
    type: "Person",
    name: "ada",
    spec: { name: "Ada Lovelace" },
  },
  {
    apiVersion: "v1",
    type: "Wiki",
    name: "docs",
    spec: { title: "Docs" },
  },
  {
    apiVersion: "v1",
    type: "WikiPage",
    name: "docs-intro",
    spec: {
      wiki: "docs",
      title: "Intro",
      content: { format: "topik", value: "# Intro" },
    },
  },
] as const;

describe("validateResources", () => {
  test("accepts supported wiki resources", () => {
    const result = validateResources([
      {
        apiVersion: "v1",
        type: "Wiki",
        name: "docs",
        spec: { title: "Docs" },
      },
      {
        apiVersion: "v1",
        type: "WikiPage",
        name: "docs-intro",
        spec: {
          wiki: "docs",
          title: "Intro",
          content: { format: "topik", value: "# Intro" },
        },
      },
    ]);

    expect(result).toEqual({ valid: true, errors: [] });
  });

  test("accepts valid Guide resources", () => {
    const result = validateResources([
      {
        apiVersion: "v1",
        type: "Guide",
        name: "getting-started",
        spec: {
          title: "Getting Started",
          slug: "getting-started",
          content: { format: "topik", value: "# Getting Started" },
        },
      },
    ]);

    expect(result).toEqual({ valid: true, errors: [] });
  });

  test("accepts every supported v1 resource through the shared runtime boundary", () => {
    expect(validateResources(supportedResources)).toEqual({ valid: true, errors: [] });
  });

  test.each(supportedResources.filter((resource) => resource.type !== "Asset"))(
    "rejects an unsupported $type version with a typed resource diagnostic",
    (resource) => {
      expect(validateResources([{ ...resource, apiVersion: "v2" }])).toEqual({
        valid: false,
        errors: [
          {
            id: "resource-unsupported-version",
            resource: `${resource.type}/${resource.name}`,
            path: "/apiVersion",
            message: `Unsupported ${resource.type} apiVersion: v2`,
          },
        ],
      });
    },
  );

  test("preserves the typed Asset version diagnostic through shared validation", () => {
    const asset = supportedResources[0];
    expect(validateResources([{ ...asset, apiVersion: "v2" }])).toEqual({
      valid: false,
      errors: [
        {
          id: "TOPIK_ASSET_UNSUPPORTED_VERSION",
          resource: `Asset/${asset.name}`,
          path: "/apiVersion",
          message: "Unsupported Asset apiVersion",
        },
      ],
    });
  });

  test("rejects unsupported resource types explicitly", () => {
    const result = validateResources([
      {
        apiVersion: "v1",
        type: "Unknown",
        name: "something",
        spec: { title: "Something" },
      },
    ]);

    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual({
      id: "resource-unsupported-type",
      resource: "Unknown/something",
      path: "/type",
      message: "Unsupported resource type: Unknown",
    });
  });

  test.each(["constructor", "toString", "__proto__"])(
    "rejects prototype-named resource type %s without throwing",
    (type) => {
      expect(() => validateResources([{ type }])).not.toThrow();
      expect(validateResources([{ type }])).toMatchObject({
        valid: false,
        errors: [
          {
            id: "resource-unsupported-type",
            path: "/type",
            message: `Unsupported resource type: ${type}`,
          },
        ],
      });
    },
  );

  test("rejects non-object resources", () => {
    const result = validateResources([null, "broken"]);

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        id: "resource-invalid",
        resource: "unknown/unknown",
        path: "/",
        message: "Resource must be an object",
      },
      {
        id: "resource-invalid",
        resource: "unknown/unknown",
        path: "/",
        message: "Resource must be an object",
      },
    ]);
  });

  test("reports every schema violation in a resource with a typed id", () => {
    const result = validateResources([
      { apiVersion: "v1", type: "Wiki", spec: { title: 1 } },
      { type: "Wiki", name: "docs" },
    ]);

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        id: "resource-invalid",
        resource: "Wiki/unknown",
        path: "/",
        message: "must have required property 'name'",
      },
      {
        id: "resource-invalid",
        resource: "Wiki/unknown",
        path: "/spec/title",
        message: "must be string",
      },
      {
        id: "resource-invalid",
        resource: "Wiki/docs",
        path: "/apiVersion",
        message: "Resource apiVersion must be a string",
      },
    ]);
  });

  test("does not allow inherited members to satisfy resource schemas", () => {
    const valid = {
      apiVersion: "v1",
      type: "Guide",
      name: "guide",
      spec: {
        title: "Guide",
        slug: "guide",
        content: { format: "topik", value: "# Guide\n" },
      },
    };
    expect(validateResources([Object.create(valid)])).toMatchObject({ valid: false });
    expect(validateResources([{ ...valid, spec: Object.create(valid.spec) }])).toMatchObject({
      valid: false,
    });
  });

  test("preserves the typed diagnostic for contradictory Asset payload digests", () => {
    const result = validateResources([
      {
        apiVersion: "v1",
        type: "Asset",
        name: `auto-v1-${"a".repeat(52)}`,
        spec: {
          uri: `blobs/${digest}`,
          integrity: `sha256:${"f".repeat(64)}`,
          size: 7,
          mediaType: "image/png",
        },
      },
    ]);

    expect(result).toEqual({
      valid: false,
      errors: [
        {
          id: "TOPIK_ASSET_DIGEST_MISMATCH",
          resource: `Asset/auto-v1-${"a".repeat(52)}`,
          path: "/spec/integrity",
          message: "Asset payload URI and integrity must identify the same digest",
        },
      ],
    });
  });
});

const graphResources = [
  { apiVersion: "v1", type: "Person", name: "ada", spec: { name: "Ada" } },
  {
    apiVersion: "v1",
    type: "Course",
    name: "course",
    spec: { title: "Course", slug: "course", authors: ["ada"], modules: ["module"] },
  },
  {
    apiVersion: "v1",
    type: "CourseModule",
    name: "module",
    spec: { course: "course", title: "Module", slug: "module", pages: ["lesson"] },
  },
  {
    apiVersion: "v1",
    type: "CoursePage",
    name: "lesson",
    spec: {
      module: "module",
      title: "Lesson",
      slug: "lesson",
      authors: ["ada"],
      content: { format: "topik", value: "# Lesson" },
    },
  },
  {
    apiVersion: "v1",
    type: "Guide",
    name: "guide",
    spec: {
      title: "Guide",
      slug: "guide",
      authors: ["ada"],
      content: { format: "topik", value: "# Guide" },
    },
  },
  {
    apiVersion: "v1",
    type: "Wiki",
    name: "docs",
    spec: {
      title: "Docs",
      navigation: [
        { type: "page", page: "docs-intro", slug: "" },
        {
          type: "group",
          title: "More",
          children: [{ type: "link", title: "Site", href: "https://example.com" }],
        },
      ],
    },
  },
  {
    apiVersion: "v1",
    type: "WikiPage",
    name: "docs-intro",
    spec: { wiki: "docs", title: "Intro", content: { format: "topik", value: "# Intro" } },
  },
] as const;

describe("validateResourceGraph", () => {
  test("accepts a complete set of resources", () => {
    expect(validateResources(graphResources)).toEqual({ valid: true, errors: [] });
    expect(validateResourceGraph(graphResources)).toEqual({ valid: true, errors: [] });
  });

  test("reports each repeated type and name after the first", () => {
    const person = graphResources[0];
    const result = validateResourceGraph([
      person,
      { ...person, type: "Guide" },
      person,
      { ...person, spec: { name: "Other" } },
    ]);
    const duplicate = {
      id: "resource-duplicate",
      resource: "Person/ada",
      path: "/name",
      message: "must be unique: another resource has the same type and name",
    };
    expect(result).toEqual({
      valid: false,
      errors: [
        { ...duplicate, index: 2 },
        { ...duplicate, index: 3 },
      ],
    });
  });

  test("visits a circular navigation array once and a shared one on every path", () => {
    const shared = [{ type: "page", page: "gone", slug: "" }];
    const navigation: unknown[] = [
      { type: "group", title: "One", children: shared },
      { type: "group", title: "Two", children: shared },
    ];
    navigation.push({ type: "group", title: "Loop", children: navigation });

    const result = validateResourceGraph([
      { ...graphResources[5], spec: { title: "Docs", navigation } },
    ]);

    expect(result.errors.map(({ path }) => path)).toEqual([
      "/spec/navigation/0/children/0/page",
      "/spec/navigation/1/children/0/page",
    ]);
  });

  test("reports dangling references with JSON pointers", () => {
    // The Person, Course, Wiki and WikiPage that the others reference are left out.
    const result = validateResourceGraph([
      { ...graphResources[3], spec: { ...graphResources[3].spec, module: "missing" } },
      graphResources[4],
      {
        ...graphResources[5],
        spec: {
          title: "Docs",
          navigation: [
            {
              type: "tab",
              title: "Guides",
              children: [
                {
                  type: "group",
                  title: "Start",
                  children: [{ type: "page", page: "gone", slug: "" }],
                },
              ],
            },
          ],
        },
      },
      { ...graphResources[6], spec: { ...graphResources[6].spec, wiki: "other" } },
      graphResources[2],
    ]);

    expect(result.valid).toBe(false);
    expect(
      result.errors.map(({ index, resource, path, id }) => ({ index, resource, path, id })),
    ).toEqual([
      { index: 0, resource: "CoursePage/lesson", path: "/spec/module", id: "reference-unresolved" },
      {
        index: 0,
        resource: "CoursePage/lesson",
        path: "/spec/authors/0",
        id: "reference-unresolved",
      },
      { index: 1, resource: "Guide/guide", path: "/spec/authors/0", id: "reference-unresolved" },
      {
        index: 2,
        resource: "Wiki/docs",
        path: "/spec/navigation/0/children/0/children/0/page",
        id: "reference-unresolved",
      },
      {
        index: 3,
        resource: "WikiPage/docs-intro",
        path: "/spec/wiki",
        id: "reference-unresolved",
      },
      // The module lists the lesson, which now names another module.
      {
        index: 4,
        resource: "CourseModule/module",
        path: "/spec/pages/0",
        id: "membership-inconsistent",
      },
      {
        index: 4,
        resource: "CourseModule/module",
        path: "/spec/course",
        id: "reference-unresolved",
      },
    ]);
    expect(result.errors[0]?.message).toBe(
      "must reference a CourseModule in the resource set; CourseModule/missing is missing",
    );
  });

  test("requires each Course list to name exactly the children that name its parent, once", () => {
    const course = graphResources.find((resource) => resource.type === "Course")!;
    const module = graphResources.find((resource) => resource.type === "CourseModule")!;
    const lesson = graphResources.find((resource) => resource.type === "CoursePage")!;
    const people = graphResources.filter((resource) => resource.type === "Person");
    const check = (...resources: unknown[]) =>
      validateResourceGraph([...resources, ...people]).errors.map(({ resource, path, id }) => ({
        resource,
        path,
        id,
      }));
    const other = { ...lesson, name: "other" };
    expect(check(course, module, lesson)).toEqual([]);
    // A child its parent does not list.
    expect(check(course, module, lesson, other)).toEqual([
      { resource: "CoursePage/other", path: "/spec/module", id: "membership-inconsistent" },
    ]);
    // A listed name with no resource, and a name listed twice.
    expect(
      check(
        course,
        { ...module, spec: { ...module.spec, pages: ["lesson", "gone", "lesson"] } },
        lesson,
      ),
    ).toEqual([
      { resource: "CourseModule/module", path: "/spec/pages/1", id: "reference-unresolved" },
      { resource: "CourseModule/module", path: "/spec/pages/2", id: "membership-inconsistent" },
    ]);
    // A module listed by a Course it does not name.
    const second = { ...course, name: "second", spec: { ...course.spec, modules: ["module"] } };
    expect(check(course, second, module, lesson)).toEqual([
      { resource: "Course/second", path: "/spec/modules/0", id: "membership-inconsistent" },
    ]);
  });

  test("does not repeat names that are not resource names and skips malformed resources", () => {
    const result = validateResourceGraph([
      null,
      "text",
      { type: "Guide" },
      { type: "CourseModule", name: "m", spec: { course: "Bad Name\n" } },
      { type: "CoursePage", name: "p", spec: { module: 7, authors: "ada" } },
    ]);
    expect(result.errors).toEqual([
      {
        id: "reference-unresolved",
        index: 3,
        resource: "CourseModule/m",
        path: "/spec/course",
        message: "must reference a Course in the resource set; the Course is missing",
      },
    ]);
  });
});

describe("validateResourceContent", () => {
  test("accepts valid topik content and compiled Asset references", () => {
    expect(validateResourceContent(graphResources)).toEqual({ valid: true, errors: [] });
    expect(
      validateResourceContent([
        {
          ...graphResources[6],
          spec: {
            ...graphResources[6].spec,
            content: { format: "topik", value: `![Logo](asset:auto-v1-${"a".repeat(52)})\n` },
          },
        },
      ]),
    ).toEqual({ valid: true, errors: [] });
  });

  test("reports content errors at the content pointer with their line", () => {
    const result = validateResourceContent([
      {
        ...graphResources[4],
        spec: {
          ...graphResources[4].spec,
          content: { format: "topik", value: "# Guide\n\n<div>raw</div>\n" },
        },
      },
      // Other formats are not Topik content.
      {
        ...graphResources[6],
        spec: { ...graphResources[6].spec, content: { format: "other", value: "<div>" } },
      },
    ]);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    for (const error of result.errors) {
      expect(error).toMatchObject({
        id: "content-invalid",
        resource: "Guide/guide",
        path: "/spec/content/value",
      });
    }
    expect(result.errors[0]?.message).toMatch(/^line 3: /u);
  });
});

describe("Wiki navigation depth", () => {
  const nested = (levels: number) => {
    let node: unknown = { type: "page", slug: "start", page: "start" };
    for (let level = 0; level < levels; level++)
      node = { type: "group", title: "Group", children: [node] };
    return {
      apiVersion: "v1",
      type: "Wiki",
      name: "docs",
      spec: { title: "Docs", navigation: [node] },
    };
  };
  const depthError = {
    id: "resource-invalid",
    resource: "Wiki/docs",
    path: "/spec/navigation",
    message: "Navigation must not nest more than 32 levels",
  };

  test("accepts 32 levels and reports more as an error", () => {
    expect(validateResources([nested(32)])).toEqual({ valid: true, errors: [] });
    for (const levels of [33, 20_000])
      expect(validateResources([nested(levels)])).toEqual({ valid: false, errors: [depthError] });
  });

  test("reports navigation that contains itself or shares lists", () => {
    const circular: unknown[] = [];
    circular.push({ type: "group", title: "Group", children: circular });
    let shared: unknown[] = [];
    for (let level = 0; level < 60; level++)
      shared = [1, 2].map(() => ({ type: "group", title: "Group", children: shared }));
    for (const navigation of [circular, shared]) {
      const wiki = {
        apiVersion: "v1",
        type: "Wiki",
        name: "docs",
        spec: { title: "D", navigation },
      };
      expect(validateResources([wiki])).toEqual({ valid: false, errors: [depthError] });
    }
  });

  test("checks references at any depth", () => {
    for (const levels of [2, 33, 20_000])
      expect(validateResourceGraph([nested(levels)]).errors).toEqual([
        expect.objectContaining({
          id: "reference-unresolved",
          path: `/spec/navigation/0${"/children/0".repeat(levels)}/page`,
        }),
      ]);
  });
});

describe("Wiki navigation errors", () => {
  const wiki = (navigation: unknown, title: unknown = "D") => ({
    apiVersion: "v1",
    type: "Wiki",
    name: "docs",
    spec: { title, navigation },
  });
  const paths = (value: unknown) => [
    ...new Set(validateResources([value]).errors.map(({ path }) => path)),
  ];
  const link = { type: "link", title: "L", href: "https://example.com" };
  const group = (...children: unknown[]) => ({ type: "group", title: "G", children });
  const dropdown = (...children: unknown[]) => ({ type: "dropdown", title: "D", children });
  const tab = (...children: unknown[]) => ({ type: "tab", title: "T", children });

  test("reports every invalid entry at its path", () => {
    const bad = { type: "link", title: "" };
    expect(validateResources([wiki([tab(dropdown(group(link)), dropdown())])]).valid).toBe(true);
    expect(paths(wiki([link, bad, group(link, group(bad))], ""))).toEqual(
      expect.arrayContaining([
        "/spec/title",
        "/spec/navigation/1",
        "/spec/navigation/1/title",
        "/spec/navigation/2/children/1/children/0",
      ]),
    );
    expect(paths(wiki([tab(dropdown(bad)), tab(bad)]))).toEqual(
      expect.arrayContaining([
        "/spec/navigation/0/children/0/children/0",
        "/spec/navigation/1/children/0",
      ]),
    );
    // An entry without a known type does not decide what the list is.
    const unknown = paths(wiki([null, {}, tab(), tab(dropdown(bad))]));
    expect(unknown.filter((path) => path.startsWith("/spec/navigation/2"))).toEqual([]);
    expect(unknown).toContain("/spec/navigation/3/children/0/children/0/title");
    // Entries of another kind of list, and values that are no entries.
    expect(paths(wiki([tab(), link]))).toContain("/spec/navigation/1");
    expect(paths(wiki([link, tab()]))).toContain("/spec/navigation/1");
    expect(paths(wiki([group(tab())]))).toContain("/spec/navigation/0/children/0");
    const others = paths(wiki([null, "x", [], { ...link, children: [bad] }]));
    expect(others).toEqual(
      expect.arrayContaining([0, 1, 2, 3].map((index) => `/spec/navigation/${index}`)),
    );
    expect(others.filter((path) => path.includes("/children"))).toEqual([]);
    expect(paths(wiki([group("x"), { ...group(), children: "x" }]))).toEqual(
      expect.arrayContaining(["/spec/navigation/0/children/0", "/spec/navigation/1/children"]),
    );
    expect(paths(wiki("x"))).toEqual(["/spec/navigation"]);
  });

  test("validates long navigation in linear time", () => {
    const start = performance.now();
    expect(validateResources([wiki(Array(16_000).fill(link))]).valid).toBe(true);
    expect(validateResources([wiki(Array(16_000).fill(group({ type: "link" })))]).valid).toBe(
      false,
    );
    const misplaced = [{ ...link, children: Array(16_000).fill({ type: "link" }) }];
    expect(validateResources([wiki(misplaced)]).valid).toBe(false);
    // Copying the errors of all earlier entries for each entry took over 20 s.
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
