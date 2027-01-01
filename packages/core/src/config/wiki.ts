import { fullFormats } from "ajv-formats/dist/formats.js";
import { z } from "zod";
import { DEFAULT_ASSET_DIRECTORY, sourceAssetsConfigSchema } from "./assets";
import { rejectMisspelledKeys } from "./misspelled-keys";
import wikiV1Schema from "@topik/schema/wiki/v1.json" with { type: "json" };
import { sourceLabelsSchema, pageSourcePathSchema } from "./source-metadata";
import {
  exceedsWikiNavigationDepth,
  WIKI_NAVIGATION_DEPTH_MESSAGE,
} from "../wiki-navigation-depth";
import { RESOURCE_NAME_MAX_LENGTH, RESOURCE_NAME_PATTERN, SLUG_PATTERN } from "../resource-names";

const wikiNavIconPattern = new RegExp(wikiV1Schema.$defs.groupNode.properties.icon.pattern);
const wikiExternalHrefPattern = new RegExp(
  wikiV1Schema.$defs.externalTabNode.properties.href.pattern,
);
const wikiSourcePathPattern = new RegExp(wikiV1Schema.$defs.pageNode.properties.sourcePath.pattern);
// The Wiki/v1 schema checks hrefs with the `uri` format too, so the config applies the same check.
const uriFormat = fullFormats.uri as (value: string) => boolean;

type WikiPageNavNode = {
  type: "page";
  slug: string;
  source?: string;
  icon?: string;
  hidden?: boolean;
};

type WikiGroupNavNode = {
  type: "group";
  title: string;
  slug?: string;
  icon?: string;
  expanded?: boolean;
  hidden?: boolean;
  children: WikiNavNode[];
};

type WikiInternalSwitcherNavNode = {
  type: "tab" | "dropdown";
  title: string;
  slug?: string;
  icon?: string;
  hidden?: boolean;
  children: WikiNavNode[];
};

type WikiExternalSwitcherNavNode = {
  type: "tab" | "dropdown";
  title: string;
  href: string;
  icon?: string;
  hidden?: boolean;
};

type WikiLinkNavNode = {
  type: "link";
  title: string;
  href: string;
  icon?: string;
  hidden?: boolean;
};

export type WikiNavNode =
  | string
  | WikiPageNavNode
  | WikiGroupNavNode
  | WikiInternalSwitcherNavNode
  | WikiExternalSwitcherNavNode
  | WikiLinkNavNode;

const pathSegment = z
  .string()
  .min(1)
  .max(256)
  .regex(SLUG_PATTERN, "Slugs must be lowercase DNS-style segments");

const wikiPagePath = z
  .string()
  .min(1)
  .max(512)
  .regex(
    /^(?:[a-z0-9]+(?:-[a-z0-9]+)*)(?:\/(?:[a-z0-9]+(?:-[a-z0-9]+)*))*$/,
    "Wiki page paths must use lowercase DNS-style segments separated by '/'",
  );

const title = z.string().min(1).max(256);
const icon = z
  .string()
  .min(1)
  .max(256)
  .regex(wikiNavIconPattern, "Icons must be lowercase DNS-style names")
  .optional();
const href = z
  .string()
  .max(2048)
  .refine(
    (value) => {
      if (!wikiExternalHrefPattern.test(value) || !uriFormat(value)) return false;
      try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
      } catch {
        return false;
      }
    },
    { message: "href must be a valid http or https URL without a username or password" },
  );

const navNodeSchema: z.ZodType<WikiNavNode> = z.lazy(() =>
  z.union([
    wikiPagePath,
    z
      .object({
        type: z.literal("page"),
        slug: wikiPagePath,
        source: pageSourcePathSchema
          .refine(
            (value) => wikiSourcePathPattern.test(value),
            "Wiki page sources cannot contain backslashes, '?', '#', '%' or ':'",
          )
          .optional(),
        icon,
        hidden: z.boolean().optional(),
      })
      .strict(),
    // Selected by `type`, so that only one option reads `children`. Otherwise the error for a
    // mistake in them would double with each level.
    z.discriminatedUnion("type", [
      z
        .object({
          type: z.literal("group"),
          title,
          slug: pathSegment.optional(),
          icon,
          expanded: z.boolean().optional(),
          hidden: z.boolean().optional(),
          children: z.array(navNodeSchema).default([]),
        })
        .strict(),
      z
        .object({
          type: z.union([z.literal("tab"), z.literal("dropdown")]),
          title,
          slug: pathSegment.optional(),
          icon,
          hidden: z.boolean().optional(),
          children: z.array(navNodeSchema).default([]),
        })
        .strict(),
    ]),
    z
      .object({
        type: z.union([z.literal("tab"), z.literal("dropdown")]),
        title,
        href,
        icon,
        hidden: z.boolean().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("link"),
        title,
        href,
        icon,
        hidden: z.boolean().optional(),
      })
      .strict(),
  ]),
);

function nodeKind(node: WikiNavNode): "tab" | "dropdown" | "sidebar" {
  if (typeof node !== "string" && node.type === "tab") return "tab";
  if (typeof node !== "string" && node.type === "dropdown") return "dropdown";
  return "sidebar";
}

function validateHomogeneousLevel(
  nodes: WikiNavNode[],
  allowed: ReadonlySet<"tab" | "dropdown" | "sidebar">,
  path: Array<string | number>,
  context: z.RefinementCtx,
): void {
  const kinds = nodes.map(nodeKind);
  nodes.forEach((_node, index) => {
    const kind = kinds[index];
    if (!allowed.has(kind)) {
      const nodePath = [...path, index];
      context.addIssue({
        code: "custom",
        path: nodePath,
        message: `Navigation ${kind} nodes are not allowed at ${formatConfigPath(nodePath)}`,
      });
    }
  });

  const expectedKind = kinds[0];
  kinds.forEach((kind, index) => {
    if (kind === expectedKind) return;
    const nodePath = [...path, index];
    context.addIssue({
      code: "custom",
      path: nodePath,
      message: `Navigation surfaces cannot be mixed at the same level: expected ${expectedKind}, found ${kind} at ${formatConfigPath(nodePath)}`,
    });
  });

  nodes.forEach((node, index) => {
    if (typeof node === "string" || !("children" in node)) return;
    const childPath = [...path, index, "children"];
    if (node.type === "tab") {
      validateHomogeneousLevel(node.children, new Set(["dropdown", "sidebar"]), childPath, context);
    } else {
      validateHomogeneousLevel(node.children, new Set(["sidebar"]), childPath, context);
    }
  });
}

function validateUniquePageRoutes(
  nodes: WikiNavNode[],
  path: Array<string | number>,
  context: z.RefinementCtx,
  prefix = "",
  routes = new Map<string, Array<string | number>>(),
): void {
  nodes.forEach((node, index) => {
    const nodePath = [...path, index];
    if (typeof node === "string" || node.type === "page") {
      const localPath = typeof node === "string" ? node : node.slug;
      const sourcePath = joinNavigationPath(prefix, localPath);
      const route = sourcePath === "index" ? "" : sourcePath.replace(/\/index$/, "");
      const previousPath = routes.get(route);
      if (previousPath) {
        context.addIssue({
          code: "custom",
          path: nodePath,
          message: `Navigation contains duplicate page route /${route}: first defined at ${formatConfigPath(previousPath)}, duplicated at ${formatConfigPath(nodePath)}`,
        });
      } else {
        routes.set(route, nodePath);
      }
      return;
    }
    if ("children" in node) {
      validateUniquePageRoutes(
        node.children,
        [...nodePath, "children"],
        context,
        joinNavigationPath(prefix, node.slug),
        routes,
      );
    }
  });
}

function formatConfigPath(path: Array<string | number>): string {
  return path.reduce<string>(
    (formatted, segment) =>
      typeof segment === "number"
        ? `${formatted}[${segment}]`
        : formatted
          ? `${formatted}.${segment}`
          : segment,
    "",
  );
}

function joinNavigationPath(prefix: string, path?: string): string {
  if (!path) return prefix;
  return prefix ? `${prefix}/${path}` : path;
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Must be a hex color (e.g. #ff73a8)");

// Strict like the Wiki/v1 theme, so a misspelled key fails instead of being dropped.
const themeSchema = z
  .object({
    colors: z
      .object({
        primary: hexColor,
        light: hexColor.optional(),
        dark: hexColor.optional(),
      })
      .strict()
      .optional(),
    appearance: z
      .object({
        default: z.enum(["light", "dark", "system"]).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const WIKI_PAGE_NAME_HASH_LENGTH = 16;
const MAX_WIKI_ID_FOR_PAGE_NAMES = RESOURCE_NAME_MAX_LENGTH - WIKI_PAGE_NAME_HASH_LENGTH - 1;

const wikiConfigSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(
        MAX_WIKI_ID_FOR_PAGE_NAMES,
        `Wiki id must be ${MAX_WIKI_ID_FOR_PAGE_NAMES} characters or fewer`,
      )
      .regex(RESOURCE_NAME_PATTERN),
    title: z.string().min(1).max(256),
    labels: sourceLabelsSchema.optional(),
    assets: sourceAssetsConfigSchema.default({ directory: DEFAULT_ASSET_DIRECTORY }),
    description: z.union([z.string().max(1024), z.null()]).optional(),
    navigation: z.array(navNodeSchema).optional(),
    theme: themeSchema.optional(),
  })
  .superRefine((config, context) => {
    const sources = new Set<string>();
    const visit = (nodes: WikiNavNode[]) => {
      for (const node of nodes) {
        if (typeof node === "string") continue;
        if (node.type === "page" && node.source !== undefined) {
          if (sources.has(node.source))
            context.addIssue({
              code: "custom",
              path: ["navigation"],
              message: "Page sources must be unique",
            });
          sources.add(node.source);
        } else if ("children" in node) visit(node.children);
      }
    };
    if (config.navigation) visit(config.navigation);
    if (config.navigation) {
      validateHomogeneousLevel(
        config.navigation,
        new Set(["tab", "dropdown", "sidebar"]),
        ["navigation"],
        context,
      );
      validateUniquePageRoutes(config.navigation, ["navigation"], context);
    }
  });

export type WikiConfig = z.infer<typeof wikiConfigSchema>;

export function parseWikiConfig(raw: unknown): WikiConfig {
  rejectMisspelledKeys(raw, Object.keys(wikiConfigSchema.shape));
  checkNavigationDepth((raw as { navigation?: unknown } | null | undefined)?.navigation);
  const config = wikiConfigSchema.parse(raw);
  // Parsing adds the empty `children` that a group may leave out, which is one more level.
  checkNavigationDepth(config.navigation);
  return config;
}

function checkNavigationDepth(navigation: unknown): void {
  if (!exceedsWikiNavigationDepth(navigation)) return;
  throw new z.ZodError([
    {
      code: "custom",
      path: ["navigation"],
      message: WIKI_NAVIGATION_DEPTH_MESSAGE,
      input: undefined,
    },
  ]);
}
