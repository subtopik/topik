import { describe, expect, test } from "vite-plus/test";
import { validateTopikAssetReference } from "./asset-reference-policy";
import { compileTopikContent } from "./compile";
import { formatTopikContent } from "./format";
import { analyzeTopikContent, validateTopikHref } from "./links";
import { validateTopikContent } from "./validate";
import { representativeDiagnosticFiles } from "./test-fixtures/diagnostic-files";

describe("Topik links", () => {
  test("accepts supported internal, external, and contact links", () => {
    for (const href of [
      "#overview",
      "/guide/setup#install",
      "./setup",
      "../intro",
      "https://example.com/docs",
      "http://localhost:3000",
      "mailto:docs@example.com",
      "tel:+123456789",
    ]) {
      expect(validateTopikHref(href), href).toEqual([]);
    }
  });

  test("rejects empty, unsafe, unsupported, malformed, and protocol-relative links", () => {
    expect(validateTopikHref("")[0]?.id).toBe("link-href-empty");
    expect(validateTopikHref("javascript:alert(1)")[0]?.id).toBe("link-scheme-unsafe");
    expect(validateTopikHref("data:text/plain,test")[0]?.id).toBe("link-scheme-unsafe");
    expect(validateTopikHref("ftp://example.com")[0]?.id).toBe("link-scheme-unsupported");
    expect(validateTopikHref("custom:opaque")[0]?.id).toBe("link-scheme-unsupported");
    expect(validateTopikHref("//example.com")[0]?.id).toBe("link-url-protocol-relative");
    for (const href of [
      "https://",
      "https:///",
      "https:",
      "http:",
      "https:foo",
      "https:/foo",
      "https:\\\\evil.com",
      "https:/\\evil.com",
      "#%zz",
    ]) {
      expect(validateTopikHref(href)[0]?.id, href).toBe("link-url-invalid");
    }
  });

  test("rejects browser-normalized unsafe schemes and protocol-relative links", () => {
    for (const href of [
      "java\nscript:alert(1)",
      "data\r:text/plain,test",
      "\u0000javascript:alert(1)",
    ]) {
      expect(validateTopikHref(href)[0]?.id, JSON.stringify(href)).toBe("link-url-invalid");
    }

    for (const href of ["\\\\example.com", "/\\example.com", "\\/example.com", "\\\\topik.local"]) {
      expect(validateTopikHref(href)[0]?.id, JSON.stringify(href)).toBe(
        "link-url-protocol-relative",
      );
    }
  });

  test("returns safe generic diagnostics for malformed untrusted references", () => {
    const sentinel = "PRIVATE_VALUE";
    for (const href of [
      `https://user:${sentinel}@[`,
      `https://user:%50RIVATE_VALUE@[`,
      `hTtPs://user:${sentinel}@[`,
      `https://example.com/?token=${sentinel}#%zz`,
      `https://[${sentinel}`,
    ]) {
      const result = validateTopikHref(href);
      expect(result).toEqual([
        {
          id: "link-url-invalid",
          level: "error",
          message: "Link target is not a valid URL reference.",
        },
      ]);
      expect(JSON.stringify(result)).not.toContain(sentinel);
      expect(JSON.stringify(result)).not.toContain(href);
    }
  });

  test("never copies authored link structure into public diagnostics", () => {
    const cases = [
      ["PrivateValue:opaque", "link-scheme-unsupported", "privatevalue"],
      ["JaVaScRiPt:PRIVATE_VALUE", "link-scheme-unsafe", "javascript"],
      ["https://user:PRIVATE_VALUE@example.invalid/path", "link-url-credentials", "PRIVATE_VALUE"],
      [
        "hTtPs://user:%50RIVATE_VALUE@example.invalid/path",
        "link-url-credentials",
        "%50RIVATE_VALUE",
      ],
      ["https://example.invalid/?token=PRIVATE_VALUE#%zz", "link-url-invalid", "PRIVATE_VALUE"],
      ["hTtPs://[?token=PRIVATE_VALUE#fragment", "link-url-invalid", "PRIVATE_VALUE"],
    ] as const;

    for (const [href, id, sentinel] of cases) {
      const result = validateTopikHref(href);
      expect(result).toEqual([
        expect.objectContaining({ id, level: "error", message: expect.any(String) }),
      ]);
      const surfaces = [
        result.map(String).join("\n"),
        result.map((error) => error.message).join("\n"),
        JSON.stringify(result.map((error) => Object.keys(error))),
        JSON.stringify(result.map((error) => Object.values(error))),
        JSON.stringify(result),
      ].join("\n");
      expect(surfaces.toLowerCase()).not.toContain(sentinel.toLowerCase());
      expect(surfaces).not.toContain(href);
    }
  });

  test("enforces the canonical generated-name grammar in Asset hrefs", () => {
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    for (const finalSymbol of alphabet) {
      const href = `asset:auto-v1-${"a".repeat(51)}${finalSymbol}`;
      expect(validateTopikHref(href).length === 0, href).toBe(
        finalSymbol === "a" || finalSymbol === "q",
      );
    }
    for (const href of [
      `ASSET:auto-v1-${"a".repeat(52)}`,
      `Asset:auto-v1-${"a".repeat(52)}`,
      `asset:auto-v1-${"a".repeat(51)}`,
      `asset:auto-v1-${"a".repeat(53)}`,
      `asset:auto-v1-${"a".repeat(51)}0`,
      `asset:auto-v1-${"a".repeat(51)}A`,
      `asset:auto-v1-${"a".repeat(52)}=`,
      `asset:AUTO-v1-${"a".repeat(52)}`,
    ]) {
      expect(validateTopikHref(href)[0]?.id, href).toBe("link-asset-invalid");
    }
  });

  test("extracts headings, Markdown links, cards, and source locations", () => {
    const result = analyzeTopikContent(
      [
        "# Intro",
        "",
        "[Setup](/setup#install)",
        "",
        '{% card title="API" href="https://example.com" /%}',
      ].join("\n"),
      { file: "intro.md" },
    );

    expect(result.headings).toEqual([
      expect.objectContaining({ file: "intro.md", id: "intro", level: 1, title: "Intro" }),
    ]);
    expect(result.links).toEqual([
      expect.objectContaining({ file: "intro.md", href: "/setup#install", kind: "link" }),
      expect.objectContaining({ file: "intro.md", href: "https://example.com", kind: "card" }),
    ]);
  });

  test("reports duplicate explicit heading IDs", () => {
    const result = analyzeTopikContent("## One {% #stable %}\n\n## Two {% #stable %}");

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ id: "heading-id-duplicate", level: "error", type: "heading" }),
    ]);
  });

  test.each(representativeDiagnosticFiles)(
    "sanitizes duplicate-heading diagnostics for %s without changing structured analysis data",
    (file, label) => {
      const sentinel = "PRIVATE_VALUE_SENTINEL";
      const href = `https://example.com/?token=${sentinel}`;
      const source = [
        `## One {% #${sentinel} %}`,
        "",
        `[Reference](${href})`,
        "",
        `## Two {% #${sentinel} %}`,
      ].join("\n");
      const result = analyzeTopikContent(source, { file });

      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          file: label,
          id: "heading-id-duplicate",
          message: "Explicit heading and accordion IDs must be unique within a document.",
        }),
      ]);
      expect(JSON.stringify(result.diagnostics)).not.toContain(sentinel);
      expect(JSON.stringify(result.diagnostics)).not.toContain("SENSITIVE_DIRECTORY");
      expect(JSON.stringify(result.diagnostics)).not.toMatch(
        /FILE_CREDENTIAL_SENTINEL|QUERY_SENTINEL|FRAGMENT_SENTINEL/u,
      );
      expect(result.headings).toEqual([
        expect.objectContaining({ file, id: sentinel, title: "One" }),
        expect.objectContaining({ file, id: sentinel, title: "Two" }),
      ]);
      expect(result.links).toEqual([expect.objectContaining({ file, href })]);
    },
  );
});

describe("invisible characters in external URLs", () => {
  const forms: [string, (url: string) => string][] = [
    ["link", (url) => `[a](${url})`],
    ["autolink", (url) => `<${url}>`],
    ["reference", (url) => `[a][r]\n\n[r]: ${url}`],
    ["image", (url) => `![a](${url})`],
    ["figure", (url) => `{% figure src="${url}" alt="a" /%}`],
    ["card", (url) => `{% card title="a" href="${url}" /%}`],
  ];

  test.each(forms)("a %s admits joiners and soft hyphens only after the host", (_name, write) => {
    for (const character of ["\u200c", "\u200d", "\u00ad"]) {
      for (const url of [
        `https://fa.example.com/wiki/a${character}b`,
        `https://fa.example.com?q=a${character}b`,
        `https://fa.example.com/#a${character}b`,
        // The URL parser skips the extra slash, so the joiner is in the path.
        `https:///fa.example.com/a${character}b`,
      ]) {
        const source = write(url);
        expect(validateTopikContent(source).diagnostics, JSON.stringify(source)).toEqual([]);
        const compiled = compileTopikContent(source);
        if (!compiled.ok) throw new Error("Expected valid content");
        expect(JSON.stringify(compiled.tree)).toContain(url);
        const formatted = formatTopikContent(source);
        if (!formatted.ok) throw new Error("Expected formattable content");
        expect(formatted.formatted).toContain(url);
        // The destination is the one the encoded spelling names.
        expect(new URL(url).href).toBe(
          new URL(url.replace(character, encodeURIComponent(character))).href,
        );
      }
      for (const url of [
        `https://exa${character}mple.com/a`,
        `https://us${character}er@example.com/a`,
        `https:///exa${character}mple.com/a`,
      ])
        expect(validateTopikContent(write(url)).ok, JSON.stringify(url)).toBe(false);
    }
  });

  test.each(forms)("a %s refuses other invisible characters and says why", (_name, write) => {
    for (const character of ["\u202e", "\u2066", "\u200b", "\u2060", "\ufeff", "\u{e0041}"]) {
      const result = validateTopikContent(write(`https://example.com/a${character}b`));
      expect(result.diagnostics, JSON.stringify(character)).toHaveLength(1);
      expect(result.diagnostics[0].message).toMatch(/invisible .*percent-encode/u);
      expect(
        validateTopikContent(write(`https://example.com/a${encodeURIComponent(character)}b`)).ok,
      ).toBe(true);
    }
  });

  test("a joiner between the halves of a surrogate pair does not hide them", () => {
    for (const character of ["\u200c", "\u200d", "\u00ad"])
      expect(
        validateTopikAssetReference(`https://example.com/\ud83d${character}\ude00`).valid,
      ).toBe(false);
  });
});
