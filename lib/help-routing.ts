/** Topics of Help-page questions and `help:` routing in offering.yaml (#98). No imports: offering-yaml.ts uses it. */
export const QUESTION_TOPICS = ["technical", "material", "payment", "other"] as const;
export type QuestionTopic = (typeof QUESTION_TOPICS)[number];
export const TOPIC_LABEL: Record<QuestionTopic, string> = {
  technical: "Technical (sign-in, access, household)",
  material: "Course material",
  payment: "Payment",
  other: "Something else",
};

/** Who gets questions of each topic: "owner", "editors" or an email listed in admins.yaml. */
export type HelpRouting = Partial<Record<QuestionTopic, string[]>>;

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

export function isQuestionTopic(v: unknown): v is QuestionTopic {
  return typeof v === "string" && (QUESTION_TOPICS as readonly string[]).includes(v);
}

/** Validates `help:` in offering.yaml. */
export function parseHelpRouting(raw: unknown, prefix: (m: string) => string): HelpRouting {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(prefix("help must be a mapping of topic: [owner, editors, or emails]"));
  const out: HelpRouting = {};
  for (const [topic, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!isQuestionTopic(topic)) throw new Error(prefix(`help.${topic}: unknown topic (use ${QUESTION_TOPICS.join(", ")})`));
    const items = typeof list === "string" ? [list] : list;
    if (!Array.isArray(items) || items.length === 0) throw new Error(prefix(`help.${topic} must list owner, editors or emails`));
    out[topic] = items.map((x) => {
      const v = typeof x === "string" ? x.trim() : "";
      if (v === "owner" || v === "editors" || EMAIL_RE.test(v)) return v === "owner" || v === "editors" ? v : v.toLowerCase();
      throw new Error(prefix(`help.${topic}: "${String(x)}" is not owner, editors or an email`));
    });
  }
  return out;
}

