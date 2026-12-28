import type { Code, ListItem, Node, Nodes } from "mdast";
import type { Extension, Handle } from "mdast-util-from-markdown";
import {
  TAG_LIMITS,
  TagSyntaxError,
  type TagBranchNode,
  type TagConditionalNode,
  type TagContainerNode,
  type TagDeclarations,
  type TagDiagnostic,
  type TagSyntaxOptions,
  type TagTextNode,
  type TagTextTemplate,
  type TagAttributeValue,
} from "./types.js";
import {
  hasUnsafeConditionPath,
  invalidCodeTemplateHeader,
  parseTag,
  validateDeclarations,
} from "./grammar.js";
import { parseTextTemplate, TemplateSyntaxError } from "./templates.js";

// Structural traversal also visits children of nodes supplied by other plugins.
interface TreeNode extends Node {
  children?: TreeNode[];
  template?: TagTextTemplate;
  attributes?: Record<string, TagAttributeValue | null | undefined> | null;
}
interface Marker extends Node {
  type: "topikTagMarker";
  kind: "inline" | "block";
  value: string;
}
interface Frame {
  node: TagTextNode | TagContainerNode | TagConditionalNode | CodeTemplateFrame;
  marker: Marker;
  name: string;
  target: TreeNode[];
  /** Scope of an opening marker that already reported a diagnostic. */
  failed?: true;
}
interface CodeTemplateFrame extends TreeNode {
  type: "tagCodeTemplateFrame";
  children: TreeNode[];
}

function isMarker(node: TreeNode): node is Marker {
  return node.type === "topikTagMarker";
}

function location(message: string, node: Node, id: string, tag?: string): TagDiagnostic {
  return {
    id,
    message,
    ...(tag === undefined ? {} : { tag }),
    line: node.position?.start.line,
    column: node.position?.start.column,
  };
}

/**
 * `{%` after an even number of backslashes, with what can follow in a URL, which has no spaces: the
 * end, `$`, `/`, or a name up to the end or `%}`. Other text is percent-encoded, as in `{%e9}`.
 */
const SWALLOWED_OPENER = /\{%(?<=(?<!\\)(?:\\\\)*\{%)(?:$|[$/]|[a-z][\w-]*(?:$|\/?%\}))/;

/** A final `{%ad`: a tag if its line goes on to `%}` after the link, else an encoded byte. */
const HEX_NAME = /^\{%[\da-fA-F]{2}$/;

/** Whether the text after a link reaches `%}` in the same line, before another `{%`. */
function closesTag(siblings: readonly TreeNode[], linkIndex: number): boolean {
  const line = siblings[linkIndex].position?.start.line;
  for (let index = linkIndex + 1; index < siblings.length; index++) {
    const node = siblings[index];
    if (isMarker(node) || node.type === "break") return false;
    // Attribute values can hold other Markdown, such as emphasis or a URL.
    const text = (node.type === "link" ? node.children?.[0] : node) as TreeNode & {
      value?: string;
    };
    if (text?.type !== "text") {
      if (node.position?.end.line !== line) return false;
      continue;
    }
    const value = text.value!;
    if (index === linkIndex + 1 && !/^[^\S\r\n]/.test(value)) return false;
    const end = /[\r\n]|\{%|%\}/.exec(value);
    if (end) return end[0] === "%}";
  }
  return false;
}

/**
 * Find a tag opener inside a GFM autolink literal, whose tokenizer consumes everything up to
 * whitespace. Only literals start where their text starts: `<url>` and `[text](url)` have an
 * opening delimiter. Escaped openers and percent-encoded bytes, as in `{%22a%22:1}`, stay links.
 */
function swallowedOpener(siblings: readonly TreeNode[], linkIndex: number): Node | undefined {
  const node = siblings[linkIndex];
  const text = node.type === "link" ? (node.children?.[0] as TreeNode & { value?: string }) : null;
  const start = node.position?.start;
  if (!start || text?.type !== "text" || text.position?.start.offset !== start.offset) return;
  const index = text.value!.search(SWALLOWED_OPENER);
  if (index < 0) return;
  if (HEX_NAME.test(text.value!.slice(index)) && !closesTag(siblings, linkIndex)) return;
  const point = { line: start.line, column: start.column + index };
  return { type: "topikTagMarker", position: { start: point, end: point } };
}

function limitError(message: string, node: Node): never {
  throw new TagSyntaxError([location(message, node, "tag-content-limit")]);
}

/** Bound the tree iteratively before entering the recursive conversion walk. */
function assertTreeLimits(root: TreeNode): void {
  const pending = [{ node: root, depth: 0 }];
  let count = 1;
  while (pending.length) {
    const { node, depth } = pending.pop()!;
    if (depth > TAG_LIMITS.treeDepth)
      limitError(`Tag tree exceeds the depth limit of ${TAG_LIMITS.treeDepth}`, node);
    const children = node.children ?? [];
    count += children.length;
    const templates = node.type === "tagCodeTemplate" && node.template ? [node.template] : [];
    for (const value of Object.values(node.attributes ?? {}))
      if (value && typeof value === "object" && value.type === "topikTextTemplate")
        templates.push(value);
    for (const template of templates) count += 1 + template.segments.length;
    if (count > TAG_LIMITS.treeNodes)
      limitError(`Tag tree exceeds the node limit of ${TAG_LIMITS.treeNodes}`, node);
    for (const child of children) pending.push({ node: child, depth: depth + 1 });
  }
}

function convert(
  root: TreeNode,
  declarations: TagDeclarations,
  options: TagSyntaxOptions,
  closedFences: WeakSet<Code>,
  rawHeaders?: WeakMap<Node, string>,
): void {
  assertTreeLimits(root);
  const errors: TagDiagnostic[] = [];
  walk(root);
  if (errors.length) throw new TagSyntaxError(errors);
  // Markdown nesting and tag nesting contribute to the same final tree depth.
  assertTreeLimits(root);

  function walk(parent: TreeNode): void {
    if (!parent.children) return;
    const result: TreeNode[] = [];
    const stack: Frame[] = [];

    function append<T extends TreeNode>(node: T): void {
      (stack.at(-1)?.target ?? result).push(node);
    }

    function open(frame: Frame): void {
      if (stack.length >= TAG_LIMITS.treeDepth)
        limitError(`Tag nesting exceeds the depth limit of ${TAG_LIMITS.treeDepth}`, frame.marker);
      append(frame.node);
      stack.push(frame);
    }

    function close(name: string, marker: Marker): void {
      // A failed opening may have had no closer: it never hides an outer one.
      while (stack.at(-1)?.failed && stack.at(-1)!.name !== name) stack.pop();
      const current = stack.at(-1);
      if (!current || current.name !== name) {
        errors.push(
          location(
            `Mismatched closing tag ${name}`,
            marker,
            name === "template code" || current?.node.type === "tagCodeTemplateFrame"
              ? "topik-code-template-structure"
              : "missing-opening",
          ),
        );
        return;
      }
      current.node.position =
        current.marker.position && marker.position
          ? { start: current.marker.position.start, end: marker.position.end }
          : undefined;
      if (current.node.type === "tagCodeTemplateFrame") {
        const node = current.node;
        const code = node.children[0] as Code | undefined;
        if (node.children.length !== 1 || code?.type !== "code" || !closedFences.has(code)) {
          errors.push(
            location(
              "Code template scope requires exactly one closed fenced code block",
              current.marker,
              "topik-code-template-structure",
            ),
          );
        } else if (!rawHeaders && invalidCodeTemplateHeader(code.lang, code.meta)) {
          errors.push(
            location(
              "Code template language and metadata must fit one fence header",
              code,
              "topik-code-template-structure",
            ),
          );
        } else if (code.lang === "mermaid") {
          errors.push(
            location(
              "Code templates cannot use the interpreted mermaid language",
              code,
              "topik-code-template-language",
            ),
          );
        } else {
          try {
            const template = parseTextTemplate(
              code.value.replaceAll("\r\n", "\n").replaceAll("\r", "\n"),
              true,
            );
            Object.assign(node, {
              type: "tagCodeTemplate",
              lang: code.lang ?? null,
              meta: code.meta ?? null,
              template,
            });
            const rawHeader = rawHeaders?.get(code);
            if (rawHeader !== undefined) rawHeaders!.set(node, rawHeader);
            delete (node as TreeNode).children;
          } catch (error) {
            if (!(error instanceof TemplateSyntaxError)) throw error;
            errors.push(location(error.message, code, error.id));
          }
        }
      }
      if (current.node.type === "tagConditional") {
        for (const branch of current.node.children) {
          const end = branch.children.at(-1)?.position?.end;
          if (branch.position && end) branch.position = { start: branch.position.start, end };
        }
      }
      stack.pop();
    }

    for (const [index, child] of parent.children.entries()) {
      if (!isMarker(child)) {
        const swallowed = swallowedOpener(parent.children, index);
        if (swallowed)
          errors.push(
            location(
              "Tag directly after a bare URL is read as part of the URL; put a space before the tag, or write the URL as <https://example.com>",
              swallowed,
              "tag-placement-invalid",
            ),
          );
        walk(child);
        append(child);
        continue;
      }
      const tag = parseTag(child.value, options);
      // The tokenizer knows the context, including inside foreign node types.
      const phrasing = child.kind === "inline";
      if (tag.kind === "error") {
        errors.push(location(tag.message, child, tag.id));
        // Keep a declared tag's scope open so its valid closer is not reported too.
        const name = tag.opening;
        if (
          name !== undefined &&
          Object.hasOwn(declarations, name) &&
          (declarations[name].kind === "inline") === phrasing
        ) {
          const node: TagTextNode | TagContainerNode = {
            type: phrasing ? "tagText" : "tagContainer",
            name,
            attributes: {},
            children: [],
            position: child.position,
          };
          open({ node, marker: child, name, target: node.children, failed: true });
        }
        continue;
      }
      switch (tag.kind) {
        case "codeTemplate": {
          if (phrasing) {
            errors.push(
              location(
                "Code template markers require their own block lines",
                child,
                "topik-code-template-structure",
              ),
            );
          } else if (tag.close) {
            close("template code", child);
          } else {
            if (stack.some((frame) => frame.node.type === "tagCodeTemplateFrame"))
              errors.push(
                location(
                  "Code template scopes cannot nest",
                  child,
                  "topik-code-template-structure",
                ),
              );
            const node: CodeTemplateFrame = {
              type: "tagCodeTemplateFrame",
              children: [],
              position: child.position,
            };
            open({ node, marker: child, name: "template code", target: node.children });
          }
          break;
        }
        case "variable":
          if (!phrasing)
            errors.push(
              location("Variable tag is not valid here", child, "topik-variable-placement"),
            );
          else
            append({
              type: "tagVariable",
              path: tag.path,
              position: child.position,
            } satisfies Nodes);
          break;
        case "else": {
          const current = stack.at(-1);
          if (
            phrasing ||
            !current ||
            current.node.type !== "tagConditional" ||
            current.node.children.length > 1
          ) {
            errors.push(
              location(
                "Misplaced else tag",
                child,
                current?.node.type === "tagCodeTemplateFrame"
                  ? "topik-code-template-structure"
                  : "topik-else-placement",
              ),
            );
          } else {
            const branch: TagBranchNode = {
              type: "tagBranch",
              condition: null,
              children: [],
              position: child.position,
            };
            current.node.children.push(branch);
            current.target = branch.children;
          }
          break;
        }
        case "if": {
          if (phrasing) {
            errors.push(
              location("Block if tag is not valid here", child, "topik-conditional-placement"),
            );
          } else if (tag.close) {
            close("if", child);
          } else {
            // Keep the scope open so its valid else and closer are not reported too.
            if (hasUnsafeConditionPath(tag.expression))
              errors.push(
                location(
                  "Unsafe variable path in if expression",
                  child,
                  "topik-expression-invalid",
                ),
              );
            const branch: TagBranchNode = {
              type: "tagBranch",
              condition: tag.expression,
              children: [],
              position: child.position,
            };
            const node: TagConditionalNode = {
              type: "tagConditional",
              children: [branch],
              position: child.position,
            };
            open({ node, marker: child, name: "if", target: branch.children });
          }
          break;
        }
        case "component": {
          if (!Object.hasOwn(declarations, tag.name)) {
            errors.push(location(`Unknown tag ${tag.name}`, child, "tag-undefined", tag.name));
            break;
          }
          const { kind } = declarations[tag.name];
          if ((kind === "inline") !== phrasing) {
            errors.push(
              location(
                `${kind === "block" ? "Block" : "Inline"} tag ${tag.name} is not valid here`,
                child,
                "tag-placement-invalid",
                tag.name,
              ),
            );
          } else if (tag.close) {
            close(tag.name, child);
          } else {
            const fields = {
              name: tag.name,
              attributes: { ...tag.attributes },
              position: child.position,
            };
            if (!phrasing && tag.selfClosing) {
              append({ ...fields, type: "tagLeaf", children: [] } satisfies Nodes);
            } else {
              const node: TagTextNode | TagContainerNode = {
                ...fields,
                type: phrasing ? "tagText" : "tagContainer",
                children: [],
              };
              if (tag.selfClosing) append(node);
              else open({ node, marker: child, name: tag.name, target: node.children });
            }
          }
          break;
        }
      }
    }
    for (const current of stack)
      if (!current.failed)
        errors.push(
          location(
            `Unclosed tag ${current.name}`,
            current.marker,
            current.node.type === "tagCodeTemplateFrame"
              ? "topik-code-template-structure"
              : "missing-closing",
          ),
        );
    // Markdown saw separate markers and body blocks. Once grouped, only gaps
    // between the item's direct children count toward its spread flag.
    if (
      parent.type === "listItem" &&
      parent.children.some(isMarker) &&
      result.every((child) => child.position)
    ) {
      (parent as ListItem).spread = result.some((child, index) => {
        const previousEnd = result[index - 1]?.position?.end.line;
        return previousEnd !== undefined && child.position!.start.line > previousEnd + 1;
      });
    }
    parent.children = result;
  }
}

/** Build tag nodes after Markdown has established block and phrasing boundaries. */
export function tagFromMarkdown(
  declarations: TagDeclarations,
  options: TagSyntaxOptions = {},
): Extension {
  validateDeclarations(declarations, options);
  // Micromark emits a fence event only for a valid opening/closing fence.
  // Counting events avoids source heuristics around list/quote indentation.
  const fenceCounts = new WeakMap<Code, number>();
  const closedFences = new WeakSet<Code>();
  const exit: Handle = function (token) {
    this.exit(token);
  };
  return {
    enter: {
      topikTextTag: enter("inline"),
      topikFlowTag: enter("block"),
      codeFencedFence(token) {
        const node = this.stack.findLast((item) => item.type === "code") as Code | undefined;
        if (!node) return;
        const count = (fenceCounts.get(node) ?? 0) + 1;
        fenceCounts.set(node, count);
        if (count === 1 && options.fencedCodeHeaders)
          options.fencedCodeHeaders.set(
            node,
            this.sliceSerialize(token).replace(/^(?:`{3,}|~{3,})[ \t]*/, ""),
          );
        if (count === 2) closedFences.add(node);
      },
    },
    exit: { topikTextTag: exit, topikFlowTag: exit },
    transforms: [
      (tree) => {
        convert(tree, declarations, options, closedFences, options.fencedCodeHeaders);
      },
    ],
  };

  function enter(kind: Marker["kind"]): Handle {
    return function (token) {
      const marker: Marker = { type: "topikTagMarker", kind, value: this.sliceSerialize(token) };
      // Temporary markers are intentionally absent from public mdast node maps.
      // The transform consumes them all before returning the public tree.
      this.enter(marker as unknown as Nodes, token);
    };
  }
}
