import { createRoot } from "react-dom/client";
import { ConfirmActionButton } from "../../components/admin/ConfirmActionButton";
import { OutlineEditor } from "../../components/admin/OutlineEditor";
import { SitePageCreateForm } from "../../components/admin/SitePageCreateForm";
import { record } from "./structure-action-stubs";

const outline = [
  { slug: "one", title: "Lesson one", hidden: false, live: true, pages: [{ slug: "one-a", title: "Intro", hidden: false }, { slug: "one-b", title: "Numbers", hidden: true }] },
  { slug: "two", title: "Lesson two", hidden: false, pages: [{ slug: "two-a", title: "Overview", hidden: false }] },
];
createRoot(document.querySelector("#root")!).render(
  <>
    <SitePageCreateForm siteSlug="promo" disabled={false} />
    <ConfirmActionButton action={record("delete").bind(null, "promo", "old")} label="Delete page" busyLabel="Deleting…" question="Delete page “Old”? Its text is removed." danger />
    <OutlineEditor offeringSlug="course" outline={outline} hash="h1" />
  </>
);
