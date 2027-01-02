---
title: Content format and normalization
description: Write Topik Markdown and preserve authored content through validation and formatting.
---

# Content format and normalization

Topik Markdown combines Markdown with declarative components, variables, and
conditions. `@topik/content` validates and formats that source, and compiles it
to a reader tree for rendering. The authored document is always the source you
edit and store. This page is for authors who write documents and for developers
who validate, format or store them.

## Write a document

```markdown
# Getting started {% #getting-started %}

Follow the [setup instructions](https://example.com/setup).

{% callout variant="tip" title="Before you begin" %}
Keep a **backup** of your work.
{% /callout %}

Status: {% badge variant="success" %}ready{% /badge %}.
```

A component is written as a tag between `{%` and `%}`:

- Block tags occupy their own lines. Inline tags appear inside prose.
- Properties are literal strings, numbers, or booleans. Selected built-in text
  properties also accept explicit [text templates](./templates.md).
- Topik checks property names, values, and tag placement against the component
  schema.

## Supported Markdown

Topik supports headings, paragraphs, emphasis, strong and strikethrough marks,
inline and fenced code, lists and task lists, blockquotes, hard breaks, links,
images, reference definitions, [footnotes](#footnotes), and tables with
alignment. Leading YAML frontmatter is preserved when formatting and omitted from
rendered content.

Raw HTML and executable MDX are unsupported. Topik uses Markdoc-style
tag delimiters but does not implement the full Markdoc language. Topik refuses
unsupported content with a diagnostic; it never flattens it silently.

### Heading anchors

Write `{% #stable-id %}` after a heading to set its anchor. Explicit IDs are
case-sensitive.

Without an explicit ID, Topik generates the anchor from the authored heading
text. A heading whose text yields no anchor characters, such as an empty or
image-only heading, uses `section`. Duplicate anchors receive `-1`, `-2` and so
on, and this applies to `section` too.

Headings in every conditional branch reserve their IDs before evaluation, so
hiding a branch does not rename the anchors in the remaining content.

A generated ID that carries a number depends on position: adding or removing
an earlier heading with the same title moves `details-1` to another heading,
and links to it still resolve, now to the wrong section. The compiler warns
about links to a generated ID whose title other headings share, including the
first one, `details` (`link-fragment-positional`). Titles that differ only in
punctuation can count as shared too: `C++` and `C#` both slug to `c`, so they
get `c` and `c-1`. A title that ends in a number counts too when that numbering
can reach it: with two `Step` headings, `Step 1` gets `step-1` or `step-2`
depending on order. Give such a heading an explicit ID and link to that instead.

### Accordion anchors

Accordions are link targets too, and share the heading IDs. Write `id` to set
an accordion's anchor; without it, Topik generates one from the `title`, in
document order with the headings, so `## FAQ` followed by an accordion titled
"FAQ" gives `faq` and `faq-1`. Accordions in [footnotes](#footnotes) come last,
wherever the notes are written, in the order the document first references them,
counting every conditional branch:

```markdown
{% accordion title="How are answers graded?" id="grading" %}
Each correct answer scores one point.
{% /accordion %}

See [grading](#grading).
```

Explicit IDs use the same characters as `{% #id %}` (`topik-accordion-id`) and
are unique across headings and accordions (`heading-id-duplicate`). Like heading
IDs, they cannot start with `fn:` or `fnref:` (`topik-heading-id-reserved`). A link to a
generated accordion ID whose title another heading or accordion shares warns
with `link-fragment-positional`, as for headings; give the accordion an `id`. Variables in
a template title, such as `title=t"Week {% $week %}"`, do not contribute to the
generated ID, like variables in a heading. Accordions are not headings: they do
not appear in a page's outline or provide its title. Opening a link to an
accordion, or to an element inside one, opens the accordion.

### Footnotes

```markdown
Topik validates content[^validation] before it compiles it.[^1]

[^1]: Compilation also resolves assets.

[^validation]: Validation checks every conditional branch.

    A footnote can hold several paragraphs, lists and code.
```

A reference `[^label]` links to the definition `[^label]: …` with the same
label, ignoring letter case. Renderers number footnotes in order of first
reference and list them at the end of the content, so the label is only a name:
`[^validation]` above is shown as 1 and `[^1]` as 2.

- **Definitions** belong at the top level of the document. They can be written
  anywhere there, such as after the paragraph that cites them. Formatting and
  editors write every definition at the end, in order of first reference; the
  position is spelling, not meaning.
- **Labels** are one word and unique in the document, across all conditional
  branches. Formatting keeps their authored spelling. A reference in a table
  cell writes a `|` in its label as `\|`, like any pipe in a cell; a tree built
  in code that puts a bare `|` there reports `topik-reference-label`.
- **References** work wherever inline content does, including headings, lists,
  table cells and inline components, but not inside links, inside a footnote, or
  inside a quiz explanation, which appears only after the reader answers.
- **Content** is block content without headings, link definitions or
  conditionals: a note is part of the page it annotates, so headings stay in the
  outline and link labels resolve the same wherever the note is written. To show
  a note only to some readers, make its reference conditional.
- A reference in a hidden conditional branch is not shown, and a footnote whose
  references are all hidden is left out of the evaluated content without its
  body being evaluated. A footnote whose body evaluates to nothing is left out
  with its references. References inside a component that does not render are
  not numbered.
- Footnotes link with the anchors `fn:N` and `fnref:N`, so explicit heading and
  accordion IDs cannot start with `fn:` or `fnref:` (`topik-heading-id-reserved`).

Topik refuses a definition inside a quote, list, component or conditional
branch (`topik-footnote-placement`), a label defined twice
(`topik-footnote-duplicate`), a definition that nothing references
(`topik-footnote-unreferenced`), a reference inside a footnote
(`topik-footnote-nested`) and a heading, link definition or conditional inside a
footnote (`topik-footnote-content`). Without a definition, Markdown keeps `[^label]` as
text; a tree built in code reports `topik-footnote-missing`.

### Links, tables and inline marks

- Bare URLs and email addresses stay text. See [Links](./autolinks.md) for
  explicit link syntax.
- The table header sets the column count. Missing body cells become empty cells;
  extra body cells are refused.
- Formatting pads table columns by display width: an emoji or CJK character
  counts as two columns and a combining mark as none, so the pipes line up in
  an editor. This matches Prettier, except that Prettier counts combining marks
  outside U+0300–U+036F (such as U+1AB0) as one column.
- Emphasis and strong each support at most two nesting levels of their own
  kind. Strikethrough cannot contain strikethrough.

## Built-in components

| Component                                   | Use                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------- |
| `callout`                                   | A block of prose with an optional `title` and `variant`.                  |
| `accordion`                                 | Collapsible block content with a required `title`; a link target.         |
| `columns`, `column`                         | Side-by-side cells: cards or columns of any block content.                |
| `card`                                      | A card with a title and optional link, icon and body.                     |
| `tabs`, `tab`                               | Tab panels; each `tab` needs a `title`.                                   |
| `steps`, `step`                             | An ordered sequence of blocks, with optional step titles.                 |
| `codeGroup`, `codeTab`                      | Labeled code panels containing fenced code.                               |
| `figure`                                    | A self-closing image with `src`, `alt`, and optional caption/dark source. |
| `video`                                     | A self-closing video with `src`, `title`, and optional caption/poster.    |
| `youtube`                                   | A self-closing YouTube video with `src`, `title`, and optional caption.   |
| `math`, `mathInline`                        | Self-closing block or inline formulas with a `content` property.          |
| `badge`, `underline` (alias `u`)            | Inline status text or underlined text.                                    |
| `kbd`                                       | An inline key, such as `{% kbd %}Ctrl{% /kbd %}+{% kbd %}C{% /kbd %}`.    |
| `quiz`, `question`, `choice`, `explanation` | Questions, answer choices, and explanations.                              |

A `kbd` holds one key, named by text that is not only whitespace
(`topik-kbd-children`); write a combination as several keys. Two keys need an
escape: write the backslash key as `{% kbd %}\\{% /kbd %}`, since a single
backslash escapes the closing tag, and in a table cell write the pipe key as
`\|`, since a bare `|` ends the cell.

A `quiz` holds one or more `question` components. A question holds at least two
`choice` components and an optional `explanation` after the choices, which the
reader sees after answering (`topik-question-explanation-placement`). A single-choice question, the default, has exactly one choice with
`correct=true`; a question with `type="multiple-choice"` has at least one. A
question has no prompt of its own, so write the prompt as text before the quiz:

```markdown
Which command checks content without writing compiled output?

{% quiz %}
{% question %}
{% choice correct=true %}
`topik lint`
{% /choice %}

{% choice %}
`topik compile`
{% /choice %}

{% explanation %}
`topik lint` reports diagnostics and writes nothing.
{% /explanation %}
{% /question %}
{% /quiz %}
```

Some components accept only specific children. For example, the direct children
of `tabs` are `tab` components, not arbitrary blocks:

```markdown
{% tabs %}
{% tab title="Install" %}
Install the dependencies first.
{% /tab %}
{% tab title="Run" %}
Start your application.
{% /tab %}
{% /tabs %}
```

### Columns

`columns` places its cells side by side. Each cell is a `card`, or a `column`
holding any block content, and the two can be mixed:

```markdown
{% columns count=3 %}
{% card title="Install" href="./install" /%}
{% card title="Configure" href="./configure" /%}
{% card title="Deploy" href="./deploy" /%}
{% /columns %}

{% columns %}
{% column %}
Install the package, then import the renderer.
{% /column %}
{% column %}
{% figure src="images/architecture.png" alt="Architecture" /%}
{% /column %}
{% /columns %}
```

- `count` sets the number of columns, from 1 to 4, and defaults to 2. More cells
  than `count` flow into further rows.
- Cells stack on narrow screens.
- A `column` is allowed only directly inside `columns`. A `card` also stands
  alone.
- `columns` is placed wherever block content is allowed.

### Video

```markdown
{% video src="media/onboarding.mp4" title="Onboarding walkthrough" caption="Two minutes" poster="media/onboarding.png" /%}
{% video src="media/drag-and-drop.webm" title="Dragging a card" loop=true /%}
```

| Property  | Use                                                                                                 |
| --------- | --------------------------------------------------------------------------------------------------- |
| `src`     | Required. A local MP4 or WebM file, or a credential-free HTTPS URL.                                 |
| `title`   | Required, not blank. The accessible name and the text of the fallback link.                         |
| `caption` | Optional caption below the video.                                                                   |
| `poster`  | Optional image shown before playback, and in print and fallback output.                             |
| `loop`    | `true` plays a silent looping clip with a pause button instead of player controls. Default `false`. |

A `video` plays a video file in the browser's player. An external URL, including
its query such as a signed CDN token, is kept exactly as written. A normal video
loads nothing until the reader starts it; a `loop` clip starts on its own. A YouTube URL is refused with
`topik-video-youtube`: use [`youtube`](#youtube) for it.

A `video` is placed wherever block content is allowed, like `figure`: in tabs,
steps, accordions, cards, columns and quiz explanations, but never inside prose.

### YouTube

```markdown
{% youtube src="https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s" title="Installing the CLI" caption="Two minutes" /%}
```

| Property  | Use                                                                              |
| --------- | -------------------------------------------------------------------------------- |
| `src`     | Required. The video's YouTube URL, as copied from YouTube.                       |
| `title`   | Required, not blank. The accessible name of the player and the text of its link. |
| `caption` | Optional caption below the video.                                                |

`src` accepts the HTTPS forms YouTube shares: `youtube.com/watch?v=…`,
`youtu.be/…`, and `/shorts/`, `/live/` and `/embed/` paths. A `t` or `start`
parameter, such as `t=90`, `t=90s` or `t=1m30s`, sets the start time. Anything
else is refused with `topik-youtube-src`.

The page shows the title as a link to the video. The reader's browser makes no
request to YouTube until the reader plays it; the player then loads from
`youtube-nocookie.com`. Without script, and on paper, the link opens the video
on YouTube. A `youtube` is placed wherever a `video` is.

The exported `components` registry describes each component's complete property
and child rules:

- Unknown components and unknown properties are refused.
- Defaults apply when evaluating or rendering.
- Formatting preserves the distinction between an absent property and an
  explicitly empty value such as `title=""`.

### Custom components

An application adds component schemas through `config.components`. It cannot
replace the built-in schemas. A custom schema is declarative, and its properties
are literal-only. JavaScript callbacks, imports, partials, and arbitrary
expressions inside component properties are unsupported. See the
[package reference](https://github.com/subtopik/topik/blob/main/packages/content/README.md)
for a complete custom-schema example.

## Variables and conditions

The application supplies variable values. The document contains references to
them, in text and in conditions:

```markdown
{% if equals($student.role, "teacher") %}
Teacher notes for {% $student.name %}.
{% else /%}
Hello {% $student.name %}.
{% /if %}
```

Evaluation selects one branch of each condition and inserts each value as
literal text:

- A value such as `**Ada**` is inserted as those characters; it does not become
  Markdown emphasis.
- `null` and the empty string insert no text.
- Prose wrappers left empty are omitted.

[Rendering](./rendering.md#variables) shows how to supply values.

### Condition expressions

Expressions support scalar literals, variable paths, `equals`, `and`, `or`, and
`not`. Only `false` and `null` are false; `0` and an empty string are true.
`and` and `or` short-circuit.

### Evaluation errors

A missing variable is an error only when its reference is evaluated. Compilation
reports these problems:

| ID                       | Problem                               |
| ------------------------ | ------------------------------------- |
| `topik-variable-missing` | A referenced variable is not supplied |
| `topik-variable-type`    | A value has an incompatible type      |
| `topik-variable-control` | A value contains a forbidden control  |
| `topik-expression-type`  | An `equals` operand is not a scalar   |

A `topik-variable-missing` diagnostic carries the reference's line and its
`variable` path. Diagnostics never include supplied values.

### Variables in component properties and code

Use `t"..."` for supported component text attributes and a paired
`{% template code %}` scope for a fenced code example. Ordinary quoted attributes,
inline code, and unwrapped code blocks are literal. See [Text and code
templates](./templates.md) for supported locations, escaping, and value rules.

### Store the authored source

Save the authored source, not evaluated output. Evaluated output has the current
values in place of the variable references and holds only the selected branches.

Conditions control presentation, not access. An application must enforce access
to restricted content before it sends the content to a reader.

`evaluateDocument` returns a separate authoring tree and checks that the tree
can be written faithfully as Markdown. If evaluation leaves a shape that
Markdown cannot represent, such as an empty task item, it throws
`ContentEvaluationError`. Reader-tree compilation does not serialize the result,
so it accepts such shapes.

## Validate and format source

Use the source APIs at import and publishing boundaries. Parsing to an AST
checks structure only; it does not establish that URLs and asset references are
admitted.

| API                    | Result                                                            |
| ---------------------- | ----------------------------------------------------------------- |
| `validateTopikContent` | `ok` plus `diagnostics`; no rendering/evaluation.                 |
| `formatTopikContent`   | `ok: true` with `formatted`, or `ok: false` with diagnostics.     |
| `compileTopikContent`  | `ok: true` with a reader `tree`, or `ok: false` with diagnostics. |

All three return the exact supplied string in `source`. Validation checks every
authored branch, including branches that evaluation will hide.

```ts
import { formatTopikContent } from "@topik/content";

const source = "# Getting started\n\nKeep a **backup**.\n";
const result = formatTopikContent(source);

if (result.ok) {
  console.log(result.formatted);
} else {
  console.error(result.diagnostics);
  // Retain result.source for correction.
}
```

### Diagnostics

Each diagnostic has a stable `id`, a fixed `message` for that id, a `level`, and
one-based `lines` and `column` when the source location is known. The column is
where the reported node starts on its line. Messages never repeat authored text.
Common source problems include:

| ID                                                     | Problem                                                           |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| `missing-closing`, `missing-opening`                   | A tag has no matching closing tag, or a closing tag no opener     |
| `tag-unterminated`, `tag-name-invalid`                 | A tag lacks `%}`, or has no valid lowercase name                  |
| `attribute-syntax-invalid`, `duplicate-attribute`      | Malformed attribute syntax, or an attribute set twice             |
| `tag-closing-invalid`, `tag-placement-invalid`         | Attributes on a closing tag; block or inline tag misplaced        |
| `tag-undefined`                                        | An unknown component                                              |
| `topik-else-placement`, `topik-else-syntax`            | An `else` outside `if`, repeated, or not `{% else /%}`            |
| `topik-expression-invalid`                             | An unsupported condition expression                               |
| `node-undefined`                                       | Unsupported Markdown such as raw HTML or comments                 |
| `topik-footnote-placement`, `topik-footnote-duplicate` | A misplaced footnote definition or reference, or a repeated label |
| `topik-footnote-unreferenced`, `topik-footnote-nested` | A definition nothing references, or a reference inside a footnote |
| `topik-footnote-content`                               | A heading, link definition or conditional inside a footnote       |
| `topik-heading-id-placement`                           | A `{% #id %}` that does not end its heading                       |
| `topik-heading-id-reserved`                            | A `{% #id %}` or accordion `id` starting with `fn:` or `fnref:`   |
| `topik-variable-missing`, `topik-variable-type`        | A missing or incompatible variable during compilation             |

`node-undefined` diagnostics set `type` to the Markdown node type, such as
`html`. Variable diagnostics set `variable` to the
bounded authored path. Component and attribute diagnostics set `tag` to the
component name and `attribute` to the attribute name; `attribute-undefined`,
`attribute-type-invalid` and `attribute-value-invalid` also set `expected` to
what the component schema accepts, such as the allowed values of `variant`.
Diagnostics never include an authored attribute value.

### What formatting changes

Formatting changes how a document is spelled, never what it means.

It can change wrapping, indentation, list markers,
[inline mark nesting](#inline-mark-nesting), the position of
[footnote definitions](#footnotes), and other equivalent Markdown spelling. LF, CRLF, and CR inputs are accepted; the output uses LF.

It preserves text, marks, structure, properties, code and formula payloads,
destinations, reference bindings, and every conditional branch.

Topik validates and reparses the output before it returns it. Repeated
formatting is stable for the same format version and configuration.

If the output would change the document's meaning, formatting fails with
`topik-write-failed`, located at the first authored node that would change. The
result has the original source and no partially formatted output.
`writeDocument` throws in the same situation; it never returns lossy Markdown.

### Inline mark nesting

Emphasis, strong, and strikethrough are a set of marks on each piece of inline
content: text, inline code, images, hard breaks, variables, and inline
components. Two documents are the same when every piece carries the same marks:

- Nesting order and repeated marks of one kind carry no meaning. `***a***`,
  `**_a_**`, and `_**a**_` are the same document, as are `*a *b* c*` and
  `*a b c*`.
- A link carries a mark when all of its content does, so `**[a](u)**` and
  `[**a**](u)` are equal too.
- Links keep their identity: one link never becomes two, and adjacent links to
  the same destination stay separate.
- Which characters carry which marks does matter, so `**a** **b**` differs from
  `**a b**`.
- Component children, conditional branches, and block structure are compared
  separately. Marks outside an inline component do not combine with marks
  inside it.

Formatting and `writeDocument` write one canonical nesting for each paragraph,
heading, table cell, and inline component:

1. Adjacent text with the same marks is merged.
2. At each position, the mark whose run of consecutive marked content reaches
   farthest opens first and covers that whole run. Ties prefer emphasis, then
   strong, then strikethrough, so bold italics are written `_**a**_`.
3. Marks that cover exactly one link are written outside it, as in
   `**[a](u)**`. They move inside, as in `[**a**](u)s`, when a letter or other
   non-punctuation character of unmarked neighboring text would otherwise touch a
   delimiter, unless the link content starts or ends with whitespace or a hard
   break.

Formatting the canonical output again returns it unchanged.

### Delimiters and rules

Formatting spells Markdown the way Prettier and Oxfmt do, so a project can run
both formatters over the same files without them rewriting each other, except
for the two rule spellings noted below:

- Emphasis is `_a_`, or `*a*` when a character other than whitespace or
  punctuation touches either side: a letter or digit, as in `a*b*c`, where
  underscores would not form emphasis, or a symbol such as `€`. Strong is
  `**a**`. Adjacent marks that would merge use the other delimiter.
- A horizontal rule is `---`. Inside a list item it is `***`, or `---` when the
  list's bullet is `*`.
- Two rules keep `***` where Prettier writes `---`, because `---` would change
  the document: a rule that opens the document, where a leading `---` starts
  frontmatter, and a rule directly under a paragraph in a tight list item,
  where `---` would turn the paragraph into a heading. In these two cases the
  formatters rewrite each other's spelling.

## Work with trees

The AST APIs require independent plain-data nodes. Cycles, shared node objects,
getters, and executable values are refused. An application that manipulates
trees must keep to those constraints as well as the component rules.

## Versions

The current content schema version is `0.3.0` and `FORMAT_VERSION` is `2`. These
versions describe the content contract. They are separate from package versions
and from the `apiVersion` of [resource envelopes](../resources/index.md).

## Migrate from 0.1.0-alpha.8

1. Percent-encode invisible characters, and characters that change the reading
   direction, in `mailto:` and `tel:` links and in the external URLs of cards.
   They are refused with `link-url-invisible`.
2. Check links to accordions without an explicit `id` in documents that also have
   accordions in footnotes. Generated IDs number footnotes last, so such an
   accordion can have another ID. Give it an `id` to keep links stable.

## Migrate from 0.1.0-alpha.7

Content schema `0.3.0` and `FORMAT_VERSION` `2` change some syntax and the
canonical form:

1. Replace `cardGrid` with `columns`. Write `{% columns count=N %}` where you
   wrote `{% cardGrid columns=N %}`, and `{% /columns %}` for its closing tag. A
   `cardGrid` without `columns` showed three columns and `columns` without
   `count` shows two, so write `count=3` to keep that layout.
2. If your configuration registers a component named `kbd`, `video`, `youtube`,
   `column` or `columns` in `components`, rename it and the tags that use it.
   These names are built-in components now.
3. Run `topik format` once and review the result. The canonical form changed for
   emphasis and horizontal rules, so the first run rewrites them.
4. Code that passes a format version to `parseDocument` or `writeDocument` must
   pass `2`, or leave it out. Version `1` is refused.
5. Code that matched the diagnostic IDs `topik-transform-failed` or
   `parse-error` must also match the specific IDs most of those failures now
   report, such as `topik-variable-missing`, `missing-closing` or
   `tag-unterminated`. The two IDs remain for failures without a specific ID.
