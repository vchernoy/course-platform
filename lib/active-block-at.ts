/**
 * Which calculator of a page the author's cursor is in, for the preview as you type
 * (components/admin/LiveActivePreview.tsx). Read line by line rather than with the page's MDX
 * parser, which fails on a half-typed page; tests/active-block-at.spec.ts compares the two.
 */
import { activeFence, type ActiveSelection } from "./mdx-active-blocks";

type FencedBlock = { line: number; source: string; closed: boolean; fence: string };

export type ActiveBlockAt =
  /** An ```active-md block that needs nothing but its own text. `line` is its first line in the page. */
  | ({ kind: "plain" } & FencedBlock)
  /** One whose data or modules are on the server. */
  | (ActiveSelection & FencedBlock)
  /** `<ActiveDocument>`: the text itself is in a file on the server. */
  | { kind: "file"; line: number }
  /** An ```active-md block whose first line has something other than data, shared or scenario. */
  | { kind: "invalid"; line: number };

type Fence = { line: number; prefix: string; marks: string; info: string; body: number };

/** Indentation, quote and list marks, then the fence. Pages have no indented code, so any indentation will do. */
const OPENING = /^((?:[ \t>]|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))*)(`{3,}|~{3,})(.*)$/;

/** The line without the indentation (and quote marks) of its block's first line. */
function unindent(line: string, prefix: string): string {
  const strip = prefix.includes(">") ? /^[ \t>]*/ : /^[ \t]*/;
  return line.slice(Math.min(prefix.length, strip.exec(line)![0].length));
}

function closes(line: string, fence: Fence): boolean {
  const marks = unindent(line, fence.prefix).trim();
  return marks.length >= fence.marks.length && marks === fence.marks[0]!.repeat(marks.length);
}

function describe(text: string, fence: Fence, bodyEnd: number, closed: boolean): ActiveBlockAt | null {
  const [, lang, meta] = /^(\S*)(.*)$/.exec(fence.info.trim())!;
  if (lang !== "active-md") return null;
  const { line } = fence;
  const options = activeFence(meta);
  if (!options) return { kind: "invalid", line };
  const source = text.slice(fence.body, bodyEnd).split(/(\r\n|\n|\r)/)
    .map((part, i) => (i % 2 ? part : unindent(part, fence.prefix))).join("");
  return { ...(options.selection ?? { kind: "plain" }), line, source, closed, fence: fence.marks };
}

/** `<ActiveDocument source="…" />` around the cursor, in the text between two fenced blocks. */
function fileAt(text: string, from: number, to: number, cursor: number, line: number): ActiveBlockAt | null {
  for (const tag of text.slice(from, to).matchAll(/<ActiveDocument\b(?:"[^"]*"|'[^']*'|[^>"'])*>/g)) {
    const start = from + tag.index;
    if (cursor < start) return null;
    if (cursor <= start + tag[0].length) {
      return { kind: "file", line: line + text.slice(from, start).split(/\r\n|\n|\r/).length - 1 };
    }
  }
  return null;
}

/**
 * The calculator at `cursor`, or null. A block runs from the start of its first line to the end of
 * its closing one, both included; without a closing line, to the end of the page. A longer fence
 * keeps shorter ones inside it as text, as in Markdown.
 */
export function activeBlockAt(text: string, cursor: number): ActiveBlockAt | null {
  let fence: Fence | null = null;
  /** Where the text since the last fenced block begins. */
  let gap = 0;
  let gapLine = 1;
  let at = 0;
  for (let line = 1; at <= text.length; line++) {
    const found = /\r\n|\n|\r/g;
    found.lastIndex = at;
    const newline = found.exec(text);
    const end = newline ? newline.index : text.length;
    const next = newline ? end + newline[0].length : text.length + 1;
    const content = text.slice(at, end);
    if (!fence) {
      const opening = OPENING.exec(content);
      // An info string with a backtick is inline code: ```like this```.
      if (opening && !(opening[2]![0] === "`" && opening[3]!.includes("`"))) {
        if (cursor < at) return fileAt(text, gap, at, cursor, gapLine);
        fence = { line, prefix: opening[1]!, marks: opening[2]!, info: opening[3]!, body: Math.min(next, text.length) };
      }
    } else if (closes(content, fence)) {
      // The line break before the closing line isn't part of the block's text.
      const before = text.slice(fence.body, at).replace(/(?:\r\n|\n|\r)$/, "").length;
      if (cursor <= end) return describe(text, fence, fence.body + before, true);
      fence = null;
      gap = next;
      gapLine = line + 1;
    }
    at = next;
  }
  return fence ? describe(text, fence, text.length, false) : fileAt(text, gap, text.length, cursor, gapLine);
}
