/** Limits of ActiveMD documents, the same on the server and in the admin editor's preview. No Node modules. */

/** Largest ActiveDocument source, in bytes: room for a long multi-year calculator (an ActiveMD
 * calc block is itself capped at 64K characters) plus its Russian prose. */
export const ACTIVE_DOCUMENT_MAX_BYTES = 128 * 1024;

/** What the page and the preview say about a larger one. */
export const ACTIVE_DOCUMENT_TOO_LARGE = "ActiveDocument must contain at most 128 KiB of Markdown.";

/** Rendered HTML larger than this is shown as an error instead (a document of many generated elements). */
export const ACTIVE_HTML_MAX_BYTES = 4 * 1024 * 1024;

/** The size of a text in UTF-8, as `Buffer.byteLength` counts it. */
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;
