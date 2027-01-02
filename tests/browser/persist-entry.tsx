import { CopyPageLink } from "../../components/site/CopyPageLink";
import { StrictMode, useEffect, useState } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";
import { LegacyInputsProvider } from "../../components/mdx/LegacyInputsProvider";
const html = JSON.parse(document.querySelector("#payload")!.textContent!);
const query = new URLSearchParams(location.search);
const updated = query.has("updated");
const memory = location.pathname.startsWith("/persist-memory");
const language = query.has("ru") ? "ru" as const : "en" as const;
const share = location.pathname === "/persist-share" || memory ? { path: location.pathname, language, article: (query.has("edited") ? "e" : "d").repeat(32) } : undefined;
const mixed = memory ? [
  <div key="before" data-testid="before"><ActiveDocumentClient language={language} html={html.neighbor} revision={query.has("unnamed-collision") ? "f".repeat(32) : undefined} persist /></div>,
  <div key="memory" data-testid="memory"><ActiveDocumentClient scenario="temporary" revision={"f".repeat(32)} html={html.memory} persist memoryOnly localOptIn={query.has("opt-in")} language={language} /></div>,
  <div key="after" data-testid="after"><ActiveDocumentClient language={language} html={html.neighbor} persist /></div>,
  <div key="named" data-testid="named"><ActiveDocumentClient language={language} scenario={query.has("duplicate") ? "temporary" : "ordinary"} revision={(query.has("unnamed-collision") ? "a" : "f").repeat(32)} html={html.neighbor} persist /></div>,
] : undefined;
const first = <div key="a" data-testid="a"><ActiveDocumentClient language={language} scenario={share && "savings"} revision={"a".repeat(32)} html={html} persist /></div>;
const second = <div key="b" data-testid="b"><ActiveDocumentClient language={language} scenario={share && (query.has("duplicate") ? "savings" : "retire")}
  revision={(updated ? "c" : "b").repeat(32)} html={html} persist /></div>;
// A lesson as `?blocks=savings:plan,gift`: which calculators it has, in order, and their IDs.
const lesson = location.pathname === "/persist-lesson" ? (query.get("blocks") ?? "").split(",").map((block, i) => {
  const [kind, id] = block.split(":");
  return <div key={i} data-testid={id ?? `block-${i}`}><ActiveDocumentClient scenario={id} html={html[kind!]} carryOver persist /></div>;
}) : undefined;
// `?user=` stands for the scope the server gives a signed-in reader. A "test-user" event changes it
// in place, as the page's refresh does after someone signs in or out without a full reload.
function Page() {
  const [scope, setScope] = useState(query.get("user") ?? undefined);
  useEffect(() => {
    const change = (e: Event) => setScope((e as CustomEvent<string | null>).detail ?? undefined);
    window.addEventListener("test-user", change);
    // The calculators' effects ran before this one: they have read their saved values.
    document.body.dataset.started = "";
    return () => window.removeEventListener("test-user", change);
  }, []);
  return <LegacyInputsProvider scope={scope} share={share} legacyPath={memory ? "/persist-old-memory" : location.pathname === "/persist-moved" ? "/persist" : undefined}>
    {mixed ?? lesson ?? (updated ? [second, first] : [first, second])}
  </LegacyInputsProvider>;
}
const content = <>{location.pathname === "/persist-copy" && <CopyPageLink language="en" path="/s/example/article" />}<Page /></>;
// Explicit one-mount fixture for storage interleaving regressions: a second
// dev StrictMode mount could mask a transient privacy failure from the first.
const target = document.querySelector("#root")!;
const tree = query.has("single-mount") ? content : <StrictMode>{content}</StrictMode>;
if (query.has("ssr")) hydrateRoot(target, tree);
else createRoot(target).render(tree);
