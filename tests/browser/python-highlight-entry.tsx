import { hydrateRoot } from "react-dom/client";
import { PythonHighlightApp } from "./python-highlight-app";
const payload = JSON.parse(document.querySelector("#python-payload")!.textContent!);
hydrateRoot(document.querySelector("#root")!, <PythonHighlightApp {...payload} />);
