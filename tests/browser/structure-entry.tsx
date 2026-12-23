import { createRoot } from "react-dom/client";
import { ConfirmActionButton } from "../../components/admin/ConfirmActionButton";
import { SitePageCreateForm } from "../../components/admin/SitePageCreateForm";
import { record } from "./structure-action-stubs";

createRoot(document.querySelector("#root")!).render(
  <>
    <SitePageCreateForm siteSlug="promo" disabled={false} />
    <ConfirmActionButton action={record("delete").bind(null, "promo", "old")} label="Delete page" busyLabel="Deleting…" question="Delete page “Old”? Its text is removed." danger />
  </>
);
