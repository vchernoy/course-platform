import type { InputMap } from "../../lib/active-inputs";
import { scenarioLink, type SharePage } from "../../lib/active-scenario";

export type ShareBlock = SharePage & { revision: string; scenario?: string };

export function scenarioButton(label: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "active-inputs-reset";
  button.textContent = label;
  return button;
}

/** Review the exact values before copying. No URL appears in an anchor, history or a request. */
export function shareControls(doc: HTMLElement, target: ShareBlock, current: () => InputMap) {
  const ru = target.language === "ru";
  const panel = document.createElement("details");
  panel.className = "active-share";
  const title = document.createElement("summary");
  title.textContent = ru ? "Поделиться расчётом" : "Share this calculation";
  const warning = document.createElement("p");
  warning.textContent = ru
    ? "Все, у кого есть ссылка, увидят эти значения. Проверьте их перед отправкой."
    : "Anyone with the link can read these values. Review them before sharing.";
  const preview = document.createElement("pre");
  const copy = scenarioButton(ru ? "Скопировать ссылку с данными" : "Copy link with values");
  const plain = scenarioButton(ru ? "Скопировать ссылку без данных" : "Copy article link without values");
  const send = scenarioButton(ru ? "Отправить расчёт" : "Send calculation");
  send.hidden = typeof navigator.share !== "function";
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  const manual = document.createElement("input");
  manual.readOnly = true;
  manual.hidden = true;
  manual.setAttribute("aria-label", ru ? "Ссылка" : "Link");
  panel.append(title, warning, preview, copy, send, plain, status, manual);
  let reviewed: string | null = null;
  const build = (values: InputMap) => scenarioLink(location.origin, target.path, target.revision, values,
    target.scenario ? { scenario: target.scenario, article: target.article } : undefined);
  function refresh() {
    status.textContent = "";
    manual.hidden = true;
    manual.value = "";
    reviewed = null;
    preview.textContent = "";
    if (!panel.open) return;
    const values = current();
    reviewed = build(values);
    send.disabled = copy.disabled = !reviewed;
    if (!reviewed) {
      status.textContent = ru ? "Данных слишком много. Можно отправить обычную ссылку на статью."
        : "Too much data to share. You can still copy the plain article link.";
      return;
    }
    preview.textContent = [...values].map(([key, value]) => {
      const label = doc.querySelector(`[data-active-input="${CSS.escape(key)}"][aria-label]`)?.getAttribute("aria-label");
      return (label && label !== key ? label + " · " : "") + key + " = " + JSON.stringify(value);
    }).join("\n");
  }
  panel.ontoggle = refresh;
  const article = location.origin + target.path;
  async function copyLink(link: string) {
    status.textContent = "";
    manual.hidden = true;
    const valid = () => panel.open && (link === article || reviewed === link);
    try {
      await navigator.clipboard.writeText(link);
      if (valid()) status.textContent = ru ? "Ссылка скопирована" : "Link copied";
    } catch {
      if (!valid()) return;
      status.textContent = ru ? "Скопируйте ссылку вручную" : "Copy the link manually";
      manual.value = link;
      manual.hidden = false;
      manual.focus();
      manual.select();
    }
  }
  plain.onclick = () => copyLink(article);
  function reviewedLink() {
    if (panel.open && reviewed && reviewed === build(current())) return reviewed;
    refresh();
    return null;
  }
  copy.onclick = () => {
    const link = reviewedLink();
    if (link) void copyLink(link);
  };
  send.onclick = async () => {
    const url = reviewedLink();
    if (!url) return;
    status.textContent = "";
    try {
      await navigator.share({ url });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (reviewed === url) status.textContent = ru ? "Скопируйте ссылку для отправки." : "Copy the link to send it.";
    }
  };
  return { panel, refresh };
}
