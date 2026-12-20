import type { InputMap } from "../../lib/active-inputs";
import { scenarioLink, type SharePage } from "../../lib/active-scenario";

export type ShareBlock = SharePage & { revision: string };

export function scenarioButton(label: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "active-inputs-reset";
  button.textContent = label;
  return button;
}

/** Review the exact values before copying. No URL appears in an anchor, history or a request. */
export function shareControls(target: ShareBlock, current: () => InputMap) {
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
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  const manual = document.createElement("input");
  manual.readOnly = true;
  manual.hidden = true;
  manual.setAttribute("aria-label", ru ? "Ссылка с данными" : "Link with values");
  panel.append(title, warning, preview, copy, status, manual);
  let reviewed: string | null = null;
  function refresh() {
    status.textContent = "";
    manual.hidden = true;
    manual.value = "";
    reviewed = null;
    preview.textContent = "";
    if (!panel.open) return;
    const values = current();
    reviewed = scenarioLink(location.origin, target.path, target.revision, values);
    copy.disabled = !reviewed;
    if (!reviewed) {
      status.textContent = ru ? "Данных слишком много. Можно отправить обычную ссылку на статью."
        : "Too much data to share. You can still copy the plain article link.";
      return;
    }
    preview.textContent = [...values].map(([key, value]) => key + " = " + JSON.stringify(value)).join("\n");
  }
  panel.ontoggle = refresh;
  copy.onclick = async () => {
    const link = reviewed;
    if (!panel.open || !link || link !== scenarioLink(location.origin, target.path, target.revision, current())) {
      refresh();
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      if (reviewed === link) status.textContent = ru ? "Ссылка скопирована" : "Link copied";
    } catch {
      if (reviewed !== link) return;
      status.textContent = ru ? "Скопируйте ссылку вручную" : "Copy the link manually";
      manual.value = link;
      manual.hidden = false;
      manual.focus();
      manual.select();
    }
  };
  return { panel, refresh };
}
