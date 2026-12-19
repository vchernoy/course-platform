import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";
import { LegacyInputsProvider } from "../../components/mdx/LegacyInputsProvider";
const html = JSON.parse(document.querySelector("#payload")!.textContent!);
createRoot(document.querySelector("#root")!).render(
  <StrictMode>
    <LegacyInputsProvider legacyPath={location.pathname === "/persist-moved" ? "/persist" : undefined}>
      <div data-testid="a"><ActiveDocumentClient html={html} persist /></div>
      <div data-testid="b"><ActiveDocumentClient html={html} persist /></div>
    </LegacyInputsProvider>
  </StrictMode>
);
