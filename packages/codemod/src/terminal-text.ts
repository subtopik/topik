/**
 * Characters that act on a terminal instead of being shown: control characters, line and
 * paragraph separators, and the ones that reorder text.
 */
const ACTIVE_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;

/**
 * Text that may name files or quote content someone else wrote, as one line that cannot
 * recolor, erase, reorder or add lines: `\u001b` for an escape, `\n` for a line break.
 */
export function terminalLine(text: string): string {
  return text.replace(ACTIVE_CHARACTER, escapeCharacter);
}

/** The same for text of several lines, whose line breaks and tabs are kept. */
export function terminalLines(text: string): string {
  return text.replace(ACTIVE_CHARACTER, (character) =>
    character === "\n" || character === "\t" ? character : escapeCharacter(character),
  );
}

function escapeCharacter(character: string): string {
  if (character === "\n") return "\\n";
  if (character === "\r") return "\\r";
  if (character === "\t") return "\\t";
  return `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`;
}
