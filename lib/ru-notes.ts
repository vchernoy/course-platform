/**
 * Optional notes in a second language. Russian ones (`:ru[…]`, `:::ru`) go in English pages; English
 * ones (`:en[…]`, `:::en`) go in Russian pages (a site with `language: ru`).
 *
 * Optional Russian explanations in English lessons and site pages. Authors write `:ru[термин]`
 * (inline) and `:::ru … :::` (a block); readers switch them on or off with RuNotesToggle. The choice
 * is kept in this browser only and applied as `data-ru-notes="on"` on <html>; CSS shows or hides
 * the notes, so pages need no script to render them and nothing jumps on load.
 */
export const RU_NOTES_KEY = "course-platform.ru-notes.v1";

export function applyRuNotes(root: HTMLElement, on: boolean): void {
  if (on) root.dataset.ruNotes = "on";
  else delete root.dataset.ruNotes;
}

/** Runs in <head> before the first paint (next to the style boot script). */
export const RU_NOTES_BOOT_SCRIPT = `(() => { try { if (localStorage.getItem(${JSON.stringify(RU_NOTES_KEY)}) === "on") document.documentElement.dataset.ruNotes = "on"; } catch {} })();`;

/** Whether MDX source uses Russian notes (decides if a page shows the toggle). */
export function hasRuNotes(source: string): boolean {
  return /(^|[^:\w]):ru\[|^\s*:::ru\b/m.test(source);
}

/** English notes in Russian pages: the same mechanism, its own switch (`data-en-notes="on"`). */
export const EN_NOTES_KEY = "course-platform.en-notes.v1";

export function applyEnNotes(root: HTMLElement, on: boolean): void {
  if (on) root.dataset.enNotes = "on";
  else delete root.dataset.enNotes;
}

export const EN_NOTES_BOOT_SCRIPT = `(() => { try { if (localStorage.getItem(${JSON.stringify(EN_NOTES_KEY)}) === "on") document.documentElement.dataset.enNotes = "on"; } catch {} })();`;

/** Whether MDX source uses English notes (decides if a page shows the English switch). */
export function hasEnNotes(source: string): boolean {
  return /(^|[^:\w]):en\[|^\s*:::en\b/m.test(source);
}
