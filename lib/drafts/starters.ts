/**
 * Ready-made pieces for the admin editor's "Insert starter" control, in the syntax of
 * docs/mdx-authoring.md, and where in the text they go. tests/draft-starters.spec.ts runs each one
 * through the content check a draft gets before it is published.
 */

export type Starter = {
  id: string;
  label: string;
  /** Site pages have no self-tests. */
  for: readonly ("lesson" | "site")[];
  body: string;
};

const CALCULATOR = `## What you will learn

- The first idea, in one sentence
- The second idea

## Try the numbers

Change a number to see the result move.

\`\`\`\`active-md
\`\`\`calc
input deposit = 1000 in 0..1000000
input rate = 5 in 0..20
input years = 10 in 1..50
final = deposit * (1 + rate / 100) ^ years
\`\`\`

- Starting amount: :edit[Starting amount]{input=deposit format=int}
- Growth a year, %: :edit[Growth a year, percent]{input=rate}
- Years: :edit[Years]{input=years}

After :value[years]{format=int} years: **:value[final]{format=int}**
\`\`\`\`

## What to notice

:::tip
Say here what the reader should see when they change the numbers.
:::
`;

const SELF_TEST = `## Check yourself

Answer the questions, then press **Check answers**.

\`\`\`selftest
title: Check yourself
questions:
  - question: Write a question with one right answer.
    choices:
      - The right answer
      - A wrong answer
      - Another wrong answer
    answer: The right answer
    explanation: Say why it is right.
  - question: Write a question with several right answers.
    choices:
      - The first right answer
      - A wrong answer
      - The second right answer
    answer:
      - The first right answer
      - The second right answer
  - question: Write a statement that is true or false.
    answer: false
  - question: How much is 200 plus 10%?
    answer: 220
    tolerance: 0.5
\`\`\`
`;

const ENGLISH_WITH_RUSSIAN = `## A topic in English

**Compound interest** :ru[(сложный процент)] means returns earn further returns.

:::ru
Проще говоря: доход начисляется не только на вложенную сумму, но и на уже полученный доход.
:::

:::note[In short]
Sum the topic up in one or two sentences.
:::
`;

const RUSSIAN_WITH_ENGLISH = `## Тема на русском

**Сложный процент** :en[(compound interest)]: доход приносит доход.

:::en
Simply put: returns earn further returns.
:::

:::note[Коротко]
Подведите итог темы в одном-двух предложениях.
:::
`;

const STARTERS: readonly Starter[] = [
  { id: "calculator", label: "Page with a calculator", for: ["lesson", "site"], body: CALCULATOR },
  { id: "self-test", label: "Page with a self-test", for: ["lesson"], body: SELF_TEST },
  { id: "english-russian", label: "English text with Russian notes", for: ["lesson", "site"], body: ENGLISH_WITH_RUSSIAN },
  { id: "russian-english", label: "Russian text with English notes", for: ["site"], body: RUSSIAN_WITH_ENGLISH },
];

export function startersFor(variant: "lesson" | "site"): Starter[] {
  return STARTERS.filter((s) => s.for.includes(variant));
}

/**
 * Where a starter goes, and the text to insert there. It takes whole lines, set off by blank ones,
 * so it goes to the cursor's line when that is empty (or the cursor is at its start), and otherwise
 * right after the line. Nothing is replaced: with a selection, the cursor is the selection's end.
 */
export function starterInsertion(text: string, cursor: number, body: string): { at: number; insert: string } {
  let at = Math.min(Math.max(cursor, 0), text.length);
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  if (text.slice(lineStart, at).trim() !== "") {
    const lineEnd = text.indexOf("\n", at);
    at = lineEnd === -1 ? text.length : lineEnd;
  } else {
    at = lineStart;
  }
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = after.startsWith("\n\n") || after === "\n" ? "" : after === "" || after.startsWith("\n") ? "\n" : "\n\n";
  return { at, insert: `${lead}${body.trimEnd()}${tail}` };
}
