import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import HomePage from "@/app/page";
import PublicOfferingLayout from "@/app/p/layout";
import { LegalPage } from "@/components/legal/LegalPage";
import { STYLES } from "@/lib/styles";

vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: null }) }));

it("renders all style choices on public pages without a session", async () => {
  for (const shell of [await HomePage(), <PublicOfferingLayout key="course">Course</PublicOfferingLayout>,
    <LegalPage key="legal" title="Terms" updated="Today">Terms</LegalPage>]) {
    const html = renderToStaticMarkup(shell);
    expect(html).toContain('aria-label="Appearance and density"');
    for (const { id } of STYLES) expect(html).toContain('value="' + id + '"');
  }
});
