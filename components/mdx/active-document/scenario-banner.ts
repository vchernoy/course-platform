import type { Scenario } from "@/lib/active-scenario";
import { scenarioButton, type ShareBlock } from "../scenario-controls";

/** One of the reader's own named copies, opened in place of their calculator. */
export type NamedCopy = { name: string; leave: () => void };

/** The note above a temporary calculation: where it came from, whether its results may differ, and the ways out of it. */
export function scenarioBanner({ incoming, share, named, save }: {
  incoming: Scenario;
  share: ShareBlock;
  /** Without it the calculation came with a link. */
  named?: NamedCopy;
  /** Saves the calculation on the page as the reader's own. False if that failed. */
  save: () => boolean;
}): HTMLElement {
  const ru = share.language === "ru";
  const banner = document.createElement("div");
  banner.className = "active-scenario";
  banner.textContent = ru ? "Присланный расчёт. Изменения не сохраняются. " : "Shared calculation. Edits are temporary. ";
  if (named) {
    banner.textContent = ru ? "Сценарий «" + named.name + "». Изменения не сохраняются. "
      : "Scenario “" + named.name + "”. Edits are temporary. ";
    banner.tabIndex = -1;
  }
  if (incoming.revision !== share.revision) {
    banner.append(ru ? "Калькулятор или данные изменились. Результаты пересчитаны и могут отличаться. "
      : "The calculator or data changed. Recalculated results may differ. ");
  } else if (incoming.target && incoming.target.article !== share.article) {
    banner.append(ru ? "Статья обновлена. Версия калькулятора та же. "
      : "The article changed. The calculator version is unchanged. ");
  }
  const leave = scenarioButton(ru ? "Вернуться к своим значениям" : "Return to my values");
  const leaveLink = () => { location.hash = ""; };
  leave.onclick = named?.leave ?? leaveLink;
  banner.append(leave);
  if (named) return banner;
  const replace = scenarioButton(ru ? "Сохранить как свои" : "Save as my values");
  const notice = document.createElement("small");
  notice.setAttribute("role", "status");
  replace.onclick = () => {
    if (!window.confirm(ru ? "Заменить сохранённые на этом устройстве значения текущим расчётом?"
      : "Replace the values saved on this device with the current calculation?")) return;
    if (save()) leaveLink();
    else notice.textContent = ru ? "Сохранить не удалось. Расчёт остаётся временным." : "Could not save. This calculation is still temporary.";
  };
  banner.append(replace, notice);
  return banner;
}
