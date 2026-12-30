import { createRoot } from "react-dom/client";
import { StylePicker } from "../../components/theme/StylePicker";

createRoot(document.getElementById("root")!).render(<>
  <StylePicker language={location.hash === "#ru" ? "ru" : "en"} />
  <div className="active-document"><div className="active-doc">
    <label className="active-toggle"><input type="checkbox" />Show details</label>
    <details><summary>Model assumptions</summary>Constant speed</details>
    <table><thead><tr><th>Speed</th></tr></thead><tbody><tr><td>100</td></tr></tbody></table>
  </div></div>
</>);
