/**
 * Lesson pages render the lesson title as the page <h1>. Many lesson files also start with
 * `# <same title>`, which then shows twice. Drop that first heading when it repeats the title.
 */
const norm = (s: string) =>
  s
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

export function stripDuplicateTitleHeading(source: string, title: string): string {
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    // Leading MDX imports/exports/comments don't count as content.
    if (/^(import|export)\s/.test(line) || /^<!--.*-->\s*$/.test(line.trim())) continue;
    const m = /^#\s+(.+?)\s*#*\s*$/.exec(line);
    if (m && norm(m[1]!) === norm(title)) {
      lines.splice(i, 1);
      if (lines[i]?.trim() === "") lines.splice(i, 1);
      return lines.join("\n");
    }
    return source;
  }
  return source;
}
