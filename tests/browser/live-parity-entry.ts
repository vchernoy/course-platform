import { renderPlainActive } from "../../lib/active-render-core";
// What the browser's renderer makes of the samples the server has drawn (tests/active-samples.ts).
type Sample = { name: string; source: string; html: string; messages: { severity: string }[] };
const samples: Sample[] = JSON.parse(document.querySelector("#payload")!.textContent!);
document.querySelector("#result")!.textContent = samples.map(({ name, source, html, messages }) => {
  const drawn = renderPlainActive(source);
  if (name === "tooLong") return `${name}: ${drawn.ok ? "drawn" : drawn.error}`;
  const same = JSON.stringify(drawn.messages) === JSON.stringify(messages)
    && drawn.ok === !messages.some((m) => m.severity === "error") && (!drawn.ok || drawn.html === html);
  return `${name}: ${same ? "same" : `differs ${JSON.stringify(drawn)}`}`;
}).join("\n");
