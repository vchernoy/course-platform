import { createActiveRenderer } from "../../lib/active-render-client";
// What the browser's renderer makes of the samples the server has drawn (tests/active-samples.ts).
type Sample = { name: string; source: string; html: string; messages: { severity: string }[] };
const samples: Sample[] = JSON.parse(document.querySelector("#payload")!.textContent!);
const renderer = createActiveRenderer();
const lines: string[] = [];
for (const { name, source, html, messages } of samples) {
  const drawn = (await renderer.render(source))!;
  if (name === "tooLong") { lines.push(`${name}: ${drawn.ok ? "drawn" : drawn.error}`); continue; }
  const same = JSON.stringify(drawn.messages) === JSON.stringify(messages)
    && drawn.ok === !messages.some((m) => m.severity === "error") && (!drawn.ok || drawn.html === html);
  lines.push(`${name}: ${same ? "same" : `differs ${JSON.stringify(drawn)}`}`);
}
document.querySelector("#result")!.textContent = lines.join("\n");
