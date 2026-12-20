import { CopyPageLink } from "../../components/site/CopyPageLink";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";
import { LegacyInputsProvider } from "../../components/mdx/LegacyInputsProvider";
const html = JSON.parse(document.querySelector("#payload")!.textContent!);
const share = location.pathname === "/persist-share" ? { path: "/persist-share", language: "en" as const } : undefined;
createRoot(document.querySelector("#root")!).render(
  <StrictMode>
    {location.pathname === "/persist-copy" && <CopyPageLink language="en" path="/s/example/article" />}
    <LegacyInputsProvider share={share} legacyPath={location.pathname === "/persist-moved" ? "/persist" : undefined}>
      <div data-testid="a"><ActiveDocumentClient revision={"a".repeat(32)} html={html} persist /></div>
      <div data-testid="b"><ActiveDocumentClient revision={"b".repeat(32)} html={html} persist /></div>
    </LegacyInputsProvider>
  </StrictMode>
);
