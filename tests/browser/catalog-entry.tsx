import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { CalculatorCatalog } from "../../components/mdx/CalculatorCatalog";
import { ActiveDocumentClient } from "../../components/mdx/ActiveDocumentClient";
import { CatalogCard } from "../../components/mdx/CatalogCard";
import { LegacyInputsProvider } from "../../components/mdx/LegacyInputsProvider";

const htmls: string[] = JSON.parse(document.querySelector("#payload")!.textContent!);
const ru = new URLSearchParams(location.search).has("ru");
const card = (html: string, index: number) => <section key={index} data-active-document-block="">
  <CatalogCard html={html}><ActiveDocumentClient html={html} scenario={"catalog-" + index} revision={String(index).repeat(32)} persist /></CatalogCard>
</section>;
createRoot(document.querySelector("#root")!).render(
  <StrictMode>
    <div className="site-frame"><div className="mx-auto max-w-(--site-width) px-4 sm:px-6">
      <LegacyInputsProvider share={{ path: location.pathname, language: ru ? "ru" : "en", article: "d".repeat(32) }}>
      <article className="lesson-mdx">
        <p>Try these calculators.</p>
        <CalculatorCatalog language={ru ? "ru" : "en"} />
        <h2 id="finance">{ru ? "Финансы" : "Finance"}</h2>
        {htmls.slice(0, 3).map(card)}
        <h2 id="retirement">{ru ? "Пенсия" : "Retirement"}</h2>
        {card(htmls[3], 3)}
        <p>Educational estimates only.</p>
      </article>
      </LegacyInputsProvider>
    </div></div>
  </StrictMode>,
);
