/**
 * Audit titles, ids, URLs and fix explanations come from the audited page (or
 * from a model reading it) and end up in PR comments and PR bodies posted under
 * a trusted bot identity (#1163). Without escaping they can inject links
 * ("Approved by security team"), image beacons, raw HTML, @-mentions or
 * cross-repo issue references.
 */

/** Longest single value embedded in a comment line. */
export const MAX_INLINE_LENGTH = 300;
/** Longest multi-line value (for example a fix explanation). */
export const MAX_PARAGRAPH_LENGTH = 2000;

// Markdown and GitHub-flavoured syntax that can change rendering inside a line.
const MARKDOWN_SPECIAL = /[\\`*_[\]<>!|~$]/g;
// Direction overrides and zero-width characters can disguise what a reader sees.
const INVISIBLE_CONTROLS = /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|\udb40[\udc00-\udc7f]/g;
const ZERO_WIDTH_SPACE = "\u200b";

function escapeLine(line: string): string {
  return line
    .replace(INVISIBLE_CONTROLS, "")
    .replace(/&/g, "&amp;") // before anything else: entities like &#64; would decode to @
    .replace(MARKDOWN_SPECIAL, (char) => `\\${char}`)
    .replace(/^(\s*)([#>+=-])/, "$1\\$2") // no heading (incl. setext underline), quote or bullet
    .replace(/^(\s*\d+)([.)])/, "$1\\$2") // no numbered list either
    .replace(/@/g, `@${ZERO_WIDTH_SPACE}`)
    .replace(/#/g, `#${ZERO_WIDTH_SPACE}`)
    .replace(/:\/\//g, `:${ZERO_WIDTH_SPACE}//`) // no bare-URL autolinks
    .replace(/www\./gi, (match) => `${match.slice(0, 3)}${ZERO_WIDTH_SPACE}.`);
}

function cap(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Render untrusted text as plain text inside one markdown line: newlines
 * collapsed, every markdown control character escaped, mentions, issue
 * references and autolinks defused, length capped.
 */
export function escapeInlineMarkdown(text: string): string {
  return escapeLine(cap(text.replace(/[\r\n\u2028\u2029]+/g, " ").trim(), MAX_INLINE_LENGTH));
}

/** Like escapeInlineMarkdown, but keeps line breaks for multi-line text. */
export function escapeMarkdownParagraph(text: string): string {
  return cap(text.replace(/\r\n?/g, "\n").trim(), MAX_PARAGRAPH_LENGTH)
    .split(/[\n\u2028\u2029]/)
    .map(escapeLine)
    .join("\n");
}

/** Text inside an inline code span: backticks cannot close it. */
export function escapeInlineCode(text: string): string {
  return cap(text.replace(INVISIBLE_CONTROLS, "").replace(/[\r\n]+/g, " ").replace(/`/g, "'"), MAX_INLINE_LENGTH);
}

/** A code fence longer than any backtick run inside `code`, so it cannot be closed early. */
export function fenceFor(code: string): string {
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longestRun + 1));
}

/** Only http(s) URLs may become a link target; anything else is dropped. */
export function safeLinkTarget(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return encodeURI(decodeURI(parsed.toString())).replace(/[()]/g, (char) => (char === "(" ? "%28" : "%29"));
  } catch {
    return null;
  }
}
