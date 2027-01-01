import { readerKeyPart, type InputMap } from "../../lib/active-inputs";
import { readScenario, scenarioLink, type Scenario } from "../../lib/active-scenario";
import { scenarioButton, type ShareBlock } from "./scenario-controls";

const LIMIT = 10;
const valid = (s: string) => !!s && s === s.trim() && s.length <= 60 && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(s);
type Entry = { name: string; hash: string };

/** localStorage key of one calculator's named copies. */
export const namedScenariosKey = (path: string, scenario: string, scope?: string) =>
  "active-scenarios:v1:" + readerKeyPart(scope) + path + ":" + scenario;

/** Explicit local copies of a public scenario, one list per reader (`scope`, #334). Never navigate to the saved fragment. */
export function namedScenarios(target: ShareBlock, current: () => InputMap,
  open: (name: string, snapshot: Scenario) => boolean, scope?: string) {
  const { scenario, path, article, revision } = target;
  if (!scenario) return;
  const key = namedScenariosKey(path, scenario, scope);
  const ru = target.language === "ru";
  const panel = document.createElement("details");
  panel.className = "active-saved";
  const title = document.createElement("summary");
  title.textContent = ru ? "Мои сценарии" : "My scenarios";
  const help = document.createElement("small");
  help.textContent = ru ? "До 10 копий в этом браузере. Другие пользователи устройства могут увидеть данные."
    : "Save up to 10 copies in this browser. Others using this device may see them.";
  const input = document.createElement("input");
  input.placeholder = ru ? "Название сценария" : "Scenario name";
  input.setAttribute("aria-label", input.placeholder);
  input.maxLength = 60;
  input.autocomplete = "off";
  const save = scenarioButton(ru ? "Сохранить копию" : "Save a copy");
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  const list = document.createElement("div");
  panel.append(title, help, input, save, status, list);

  let entries: Entry[] = [];
  let source: string | null = null;

  function read() {
    status.textContent = "";
    save.disabled = true;
    list.replaceChildren();
    try {
      source = localStorage.getItem(key);
      if (source && source.length > 25000) throw Error();
      const data: unknown = source === null ? [] : JSON.parse(source);
      if (!Array.isArray(data) || data.length > LIMIT) throw Error();
      const seen = new Set<string>();
      entries = data.map(item => {
        if (typeof item?.name !== "string" || !valid(item.name) || seen.has(item.name) ||
            typeof item.hash !== "string" || readScenario(path, item.hash)?.target?.scenario !== scenario) {
          throw Error();
        }
        seen.add(item.name);
        return { name: item.name, hash: item.hash };
      });
      render();
    } catch {
      status.textContent = ru ? "Сохранённые сценарии недоступны." : "Saved scenarios are unavailable.";
    }
  }

  function write(next: Entry[]) {
    try {
      if (localStorage.getItem(key) !== source) {
        read();
        status.textContent = ru ? "Список изменился. Проверьте его и повторите." : "List changed. Check it and try again.";
        return;
      }
      if (next.length) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      input.value = "";
      read();
      input.focus();
    } catch {
      status.textContent = ru ? "Не удалось сохранить изменения." : "Could not save changes.";
    }
  }

  function checkName(name: string) {
    if (!valid(name) || entries.some(e => e.name === name)) {
      status.textContent = ru ? "Выберите уникальное название длиной до 60 символов."
        : "Choose a unique name of up to 60 characters.";
      return false;
    }
    return true;
  }

  function render() {
    save.disabled = entries.length >= LIMIT;
    for (const entry of entries) {
      const row = document.createElement("div");
      const label = document.createElement("bdi");
      label.textContent = entry.name;
      const load = scenarioButton(ru ? "Открыть" : "Open");
      load.onclick = () => {
        const snapshot = readScenario(path, entry.hash);
        if (!snapshot || snapshot.target?.scenario !== scenario || !open(entry.name, snapshot)) {
          status.textContent = ru ? "Сценарий несовместим. Значения не изменены."
            : "Incompatible scenario. Your values have not changed.";
        }
      };
      const rename = scenarioButton(ru ? "Переименовать" : "Rename");
      rename.onclick = () => {
        const name = window.prompt(input.placeholder, entry.name)?.trim();
        if (name !== undefined && name !== entry.name && checkName(name)) {
          write(entries.map(e => e === entry ? { ...entry, name } : e));
        }
      };
      const remove = scenarioButton(ru ? "Удалить" : "Delete");
      remove.onclick = () => {
        if (window.confirm(ru ? "Удалить сценарий «" + entry.name + "»?" : "Delete “" + entry.name + "”?")) {
          write(entries.filter(e => e !== entry));
        }
      };
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", entry.name);
      row.append(label, load, rename, remove);
      list.append(row);
    }
  }

  save.onclick = () => {
    const name = input.value.trim();
    if (!checkName(name) || entries.length >= LIMIT) return;
    const link = scenarioLink(location.origin, path, revision, current(), { scenario, article });
    if (!link) {
      status.textContent = ru ? "Слишком много данных." : "Too much data to save a copy.";
      return;
    }
    write([...entries, { name, hash: new URL(link).hash }]);
  };
  save.disabled = true;
  panel.ontoggle = () => { if (panel.open) read(); };
  return panel;
}
