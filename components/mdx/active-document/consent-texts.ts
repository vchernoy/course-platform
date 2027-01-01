/** What the local opt-in says to the reader, in both languages. */
type Text = { en: string; ru: string };

export const CONSENT_LABELS = {
  remember: { en: "Remember my inputs on this device", ru: "Запоминать мои значения на этом устройстве" },
  help: {
    en: "Inputs are not saved by default. If enabled, they stay in this browser; others using this device may see them. The calculator does not share or upload them.",
    ru: "По умолчанию значения не сохраняются. При включении они хранятся только в этом браузере; другие пользователи устройства могут их увидеть. Не передаются через калькулятор.",
  },
  clearOld: { en: "Clear previously saved values", ru: "Удалить ранее сохранённые значения" },
  confirmClearOld: {
    en: "Remove older saved inputs and copies of this calculator only?",
    ru: "Удалить старые сохранённые значения и копии только этого калькулятора?",
  },
} satisfies Record<string, Text>;

export const CONSENT_STATUS = {
  unavailable: {
    en: "This browser cannot coordinate consent across tabs; remembering is unavailable.",
    ru: "Безопасное согласование вкладок недоступно; сохранение отключено.",
  },
  incompatible: {
    en: "Saved values no longer fit this calculator. Started from defaults.",
    ru: "Сохранённые значения несовместимы. Использованы исходные значения.",
  },
  savingConsent: { en: "Saving local consent…", ru: "Сохранение согласия…" },
  notSaved: {
    en: "Could not save inputs; changes may be lost on reload.",
    ru: "Не удалось сохранить значения; при перезагрузке изменения могут пропасть.",
  },
  changedElsewhere: {
    en: "Remembering changed in another tab; current edits are temporary.",
    ru: "Сохранение отключено в другой вкладке; текущие изменения временные.",
  },
  removing: { en: "Remembering is off. Removing saved data…", ru: "Запоминание отключено. Удаление сохранённой записи…" },
  turningOff: { en: "Turning off remembering. Wait for confirmation…", ru: "Отключение запоминания. Дождитесь подтверждения…" },
  removed: {
    en: "Remembering is off; saved inputs for this consent have been removed.",
    ru: "Запоминание отключено; сохранённые значения этого режима удалены.",
  },
  anotherConsent: {
    en: "Previous consent revoked. Another tab enabled a new consent; reload to manage it.",
    ru: "Предыдущее согласие отменено. В другой вкладке включено новое согласие; перезагрузите страницу для управления им.",
  },
  recordMayRemain: {
    en: "Remembering is off, but the saved record may remain. Clear site data in your browser.",
    ru: "Запоминание отключено, но сохранённая запись могла остаться. Очистите данные сайта в браузере.",
  },
  removalUnconfirmed: {
    en: "Could not confirm revocation or removal. Try again or clear site data in your browser.",
    ru: "Не удалось подтвердить отключение или удаление. Повторите попытку или очистите данные сайта в браузере.",
  },
  oldCleared: {
    en: "Older named saved values for this calculator have been removed.",
    ru: "Ранее сохранённые именованные значения этого калькулятора удалены.",
  },
  oldMayRemain: {
    en: "Could not confirm removal of all older saved values.",
    ru: "Не удалось подтвердить удаление всех старых значений.",
  },
} satisfies Record<string, Text>;

export type ConsentStatus = keyof typeof CONSENT_STATUS;
