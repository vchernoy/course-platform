import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";
const html = JSON.parse(document.querySelector("#payload")!.textContent!);
createRoot(document.querySelector("#root")!).render(
  <StrictMode>
    <div data-testid="a"><ActiveDocumentClient html={html} persist /></div>
    <div data-testid="b"><ActiveDocumentClient html={html} persist /></div>
  </StrictMode>
);
