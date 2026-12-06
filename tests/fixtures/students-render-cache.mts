/**
 * Run by tests/students-cache.test.ts under the `react-server` condition (as Next runs Server
 * Components). Prints how often students.yaml is read for 5 access checks inside one server render,
 * and for 5 checks outside a render. Expects the content root as the working directory.
 */
import fs from "node:fs";
import { createElement } from "react";
// @ts-expect-error Next's bundled React Server Components renderer has no types.
import { renderToReadableStream } from "next/dist/compiled/react-server-dom-webpack/server.edge";

const { emailHasOfferingAccess } = await import(process.env.CP_LIB_STUDENTS!);
let reads = 0;
const read = fs.readFileSync;
(fs as { readFileSync: unknown }).readFileSync = (...args: unknown[]) => {
  if (String(args[0]).endsWith("students.yaml")) reads++;
  return (read as (...a: unknown[]) => unknown)(...args);
};
const checks = () => [1, 2, 3, 4, 5].map(() => emailHasOfferingAccess("a@x.com", "c"));

function Page() {
  return createElement("p", null, checks().join(","));
}
const html = await new Response(renderToReadableStream(createElement(Page as never), {})).text();
const inRender = reads;
reads = 0;
const outside = checks();
console.log(JSON.stringify({ inRender, outside: reads, rendered: html.includes("true,true,true,true,true"), outsideAllowed: outside.every(Boolean) }));
