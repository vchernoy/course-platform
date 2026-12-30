/**
 * Learner-chosen look for the whole platform: the portal, the course sidebar and lesson content.
 * The ids match ActiveMD's ACTIVE_STYLES (@vchernoy/active-runtime/styles.css) so documents and
 * apps share one vocabulary. Plain sets no attribute. Unknown values are plain.
 */
export const STYLE_KEY = "course-platform.style.v1";

export const STYLES = [
  { id: "plain", label: "Plain" },
  { id: "sketch", label: "Hand-drawn" },
  { id: "brutal", label: "Bold (neo-brutalism)" },
  { id: "notebook", label: "Notebook" },
  { id: "chalkboard", label: "Chalkboard" },
  { id: "paper", label: "Paper" },
  { id: "technical", label: "Technical" },
  { id: "contrast", label: "High Contrast" },
] as const;

export type StyleId = (typeof STYLES)[number]["id"];

export function styleChoice(value: unknown): StyleId {
  return STYLES.some((style) => style.id === value) ? (value as StyleId) : "plain";
}

export function applyStyle(root: HTMLElement, style: StyleId): void {
  if (style === "plain") delete root.dataset.activeStyle;
  else root.dataset.activeStyle = style;
}

export const APPEARANCE_KEY = "course-platform.appearance.v1";
export const DENSITY_KEY = "course-platform.density.v1";

// Restore each choice independently, before hydration. Never pass unchecked storage values to HTML.
export const STYLE_BOOT_SCRIPT = `(() => { try {
  const data = document.documentElement.dataset;
  const style = localStorage.getItem(${JSON.stringify(STYLE_KEY)});
  if (${JSON.stringify(STYLES.map(s => s.id).filter(id => id !== "plain"))}.includes(style)) data.activeStyle = style;
  const theme = localStorage.getItem(${JSON.stringify(APPEARANCE_KEY)});
  if (theme === "light" || theme === "dark") data.theme = theme;
  if (localStorage.getItem(${JSON.stringify(DENSITY_KEY)}) === "compact") data.density = "compact";
} catch {} })();`;
