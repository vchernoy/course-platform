import { createRoot } from "react-dom/client";
import { SelfTest } from "../../components/mdx/SelfTest";
const data = document.querySelector("#selftest-payload")!.textContent!;
createRoot(document.querySelector("#root")!).render(
  <>
    <div data-testid="test"><SelfTest data={data} /></div>
    <div data-testid="broken"><SelfTest error="question 2: answer must be true or false" /></div>
  </>
);
