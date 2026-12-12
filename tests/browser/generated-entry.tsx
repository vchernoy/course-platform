import { createRoot } from "react-dom/client";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";
const html = JSON.parse(document.querySelector("#payload")!.textContent!);
createRoot(document.querySelector("#root")!).render(<ActiveDocumentClient html={html} />);
