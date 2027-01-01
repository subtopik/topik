declare module "mdast" {
  interface HeadingData {
    topikId?: string;
    hProperties?: { id?: string };
  }
}
import type { Heading } from "mdast";
import type { Extension as ReaderExtension } from "mdast-util-from-markdown";
import { defaultHandlers, type Options, type State, type Info } from "mdast-util-to-markdown";
import type { Extension, State as TokenState, Tokenizer } from "micromark-util-types";
import type { TreeNode } from "./model.js";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    topikHeadingId: "topikHeadingId";
  }
}

export const validId = /^[A-Za-z0-9_.:-]+$/;

/** An independent inline construct, claimed before generic tag tokenization. */
export function headingIdSyntax(): Extension {
  const tokenize: Tokenizer = (effects, ok, nok) => {
    let value = "";
    return start;
    function start(code: number | null): TokenState | undefined {
      if (code !== 123) return nok(code);
      effects.enter("topikHeadingId");
      effects.consume(code);
      return percent;
    }
    function percent(code: number | null): TokenState | undefined {
      if (code !== 37) return nok(code);
      effects.consume(code);
      return hash;
    }
    function hash(code: number | null): TokenState | undefined {
      if (code === 32 || code === -2 || code === -1) {
        effects.consume(code);
        return hash;
      }
      if (code !== 35) return nok(code);
      effects.consume(code);
      return id;
    }
    function id(code: number | null): TokenState | undefined {
      if (code !== null && code > 0 && /^[A-Za-z0-9_.:-]$/.test(String.fromCharCode(code))) {
        value += String.fromCharCode(code);
        effects.consume(code);
        return id;
      }
      if (!value) return nok(code);
      return closePercent(code);
    }
    function closePercent(code: number | null): TokenState | undefined {
      if (code === 32 || code === -2 || code === -1) {
        effects.consume(code);
        return closePercent;
      }
      if (code !== 37) return nok(code);
      effects.consume(code);
      return close;
    }
    function close(code: number | null): TokenState | undefined {
      if (code !== 125) return nok(code);
      effects.consume(code);
      effects.exit("topikHeadingId");
      return ok;
    }
  };
  return { text: { 123: { tokenize } } };
}

export function headingIdFromMarkdown(): ReaderExtension {
  return {
    enter: {
      topikHeadingId(token) {
        const value = this.sliceSerialize(token).slice(2, -2).trim().slice(1);
        // Alternative text is plain text, where tags keep their source spelling too.
        if (this.stack.some((node) => node.type === "image"))
          this.enter({ type: "text", value: this.sliceSerialize(token) }, token);
        else this.enter({ type: "topikHeadingId", value } as never, token);
      },
    },
    exit: {
      topikHeadingId(token) {
        this.exit(token);
      },
    },
    transforms: [
      (root) => {
        function walk(node: TreeNode): void {
          for (const child of node.children ?? []) walk(child);
          if (node.type !== "heading") return;
          const marker = node.children?.at(-1);
          if (marker?.type !== "topikHeadingId") return;
          const heading = node as unknown as Heading;
          heading.data = { ...heading.data, topikId: marker.value };
          heading.children.pop();
          const preceding = heading.children.at(-1);
          if (preceding?.type === "text") {
            // A regular expression would rescan every run of spaces inside the heading.
            const { value } = preceding;
            let end = value.length;
            while (end > 0 && (value[end - 1] === " " || value[end - 1] === "\t")) end--;
            preceding.value = value.slice(0, end);
            if (!preceding.value) heading.children.pop();
          }
        }
        walk(root);
        return root;
      },
    ],
  };
}

/** Whether a line of text directly after this block would continue it. */
function continuesInto(block: TreeNode): boolean {
  let tail = block;
  while (["blockquote", "list", "listItem"].includes(tail.type) && tail.children?.length)
    tail = tail.children.at(-1)!;
  // Text directly after a definition starts a paragraph of its own.
  return (
    block.type === "table" ||
    tail.type === "paragraph" ||
    (tail.type === "definition" && tail !== block)
  );
}

/**
 * Headings that cannot use the setext form, which the Markdown writer chooses for a line ending.
 * In an item without blank lines its text would continue the block before it, and a blank line
 * between them would make the item loose. A hard break has no other form.
 */
function atxOnlyHeadings(root: TreeNode): WeakSet<object> {
  const result = new WeakSet<object>();
  function walk(node: TreeNode): void {
    const children = node.children ?? [];
    if (node.type === "listItem" && (node as TreeNode & { spread?: boolean }).spread === false) {
      for (const [index, block] of children.entries())
        if (
          index > 0 &&
          block.type === "heading" &&
          continuesInto(children[index - 1]) &&
          !hasBreak(block)
        )
          result.add(block);
    }
    for (const child of children) walk(child);
  }
  walk(root);
  return result;
}

function hasBreak(node: TreeNode): boolean {
  return node.type === "break" || (node.children?.some(hasBreak) ?? false);
}

export function headingToMarkdown(root: TreeNode): NonNullable<Options["extensions"]>[number] {
  const atxOnly = atxOnlyHeadings(root);
  function write(node: Heading, original: Heading, parent: unknown, state: State, info: Info) {
    if (!atxOnly.has(original) || node.depth > 2)
      return defaultHandlers.heading(node, parent as never, state, info);
    // Only levels 1 and 2 have a setext form, so write level 3 and drop the extra signs.
    const written = defaultHandlers.heading({ ...node, depth: 3 }, parent as never, state, info);
    return written.slice(3 - node.depth);
  }
  return {
    join: [(_left, right) => (atxOnly.has(right) ? 0 : undefined)],
    handlers: {
      heading(node: Heading, parent: unknown, state: State, info: Info): string {
        const id = node.data?.topikId;
        if (id === undefined) return write(node, node, parent, state, info);
        if (typeof id !== "string" || !validId.test(id)) throw new Error("Invalid heading ID");
        const children = [...node.children];
        if (children.length) children.push({ type: "text", value: " " });
        children.push({ type: "topikHeadingId", value: id } as never);
        return write({ ...node, children }, node, parent, state, info);
      },
      topikHeadingId(node: { value: string }): string {
        return `{% #${node.value} %}`;
      },
    },
  } as NonNullable<Options["extensions"]>[number];
}
