"use client";

import { useId, useMemo, useState } from "react";
import {
  isAnswered,
  isCorrect,
  isSelfTestData,
  score,
  type SelfTest as SelfTestData,
  type SelfTestQuestion,
  type SelfTestResponse,
} from "@/lib/self-test";
import type { SelfTestResult } from "@/lib/self-test-results";
import { useSelfTestScope } from "@/components/mdx/SelfTestResultsContext";

type Props = {
  /** Validated JSON from the ```selftest block (see lib/mdx-self-test-blocks.ts). */
  data?: string;
  /** Hash of `data`, the key of saved results (#18). */
  id?: string;
  /** Authoring error from the server-side parse. */
  error?: string;
};

function parse(data: string | undefined): SelfTestData | null {
  if (!data) return null;
  try {
    const raw: unknown = JSON.parse(data);
    return isSelfTestData(raw) ? raw : null;
  } catch {
    return null;
  }
}

function Problem({ message }: { message: string }) {
  return (
    <div className="my-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950" role="note" data-content-error="SelfTest">
      <strong className="font-semibold">Self-test could not load:</strong> {message}
    </div>
  );
}

function answerText(q: SelfTestQuestion): string {
  switch (q.type) {
    case "single":
      return q.choices[q.answer]!;
    case "multi":
      return q.answer.map((i) => q.choices[i]).join(", ");
    case "truefalse":
      return q.answer ? "True" : "False";
    case "number":
      return `${q.answer}${q.unit ? ` ${q.unit}` : ""}${q.tolerance ? ` (± ${q.tolerance})` : ""}`;
  }
}

function lastTime(r: SelfTestResult): string {
  const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(r.day * 86_400_000);
  return `Last time: ${r.score} of ${r.total} (${date})`;
}

export function SelfTest({ data, id, error }: Props) {
  const test = useMemo(() => parse(data), [data]);
  const baseId = useId();
  const [responses, setResponses] = useState<SelfTestResponse[]>(() => (test ? test.questions.map(() => null) : []));
  const [checked, setChecked] = useState(false);
  const scope = useSelfTestScope();
  const [last, setLast] = useState<SelfTestResult | undefined>(() => (id ? scope?.results[id] : undefined));

  function check() {
    setChecked(true);
    if (!scope || !id || !test) return;
    const result = { score: score(test, responses), total: test.questions.length };
    // Saved in the background; the page works the same if it fails.
    void scope.save({ offering: scope.offering, page: scope.page, id, ...result })
      .then((ok) => {
        if (ok) setLast({ ...result, day: Math.floor(Date.now() / 86_400_000) });
      })
      .catch(() => undefined);
  }

  if (error) return <Problem message={error} />;
  if (!test) return <Problem message="the questions are missing or malformed." />;

  const total = test.questions.length;
  const answered = test.questions.filter((q, i) => isAnswered(q, responses[i] ?? null)).length;
  const correct = checked ? score(test, responses) : 0;

  function set(i: number, value: SelfTestResponse) {
    if (checked) return;
    setResponses((prev) => prev.map((v, j) => (j === i ? value : v)));
  }

  function reset() {
    setResponses(test!.questions.map(() => null));
    setChecked(false);
  }

  return (
    <section className="my-8 rounded-xl border border-zinc-200 bg-white px-4 py-5 shadow-sm sm:px-6" aria-labelledby={`${baseId}-title`}>
      <h3 id={`${baseId}-title`} className="text-base font-semibold text-zinc-900">
        {test.title ?? "Self-test"}
      </h3>
      <p className="mt-1 text-sm text-zinc-600">
        {total} {total === 1 ? "question" : "questions"} · answers are not saved
      </p>

      <ol className="mt-5 space-y-6">
        {test.questions.map((q, i) => {
          const id = `${baseId}-q${i}`;
          const r = responses[i] ?? null;
          const ok = checked && isCorrect(q, r);
          return (
            <li key={i} className="space-y-3">
              <fieldset aria-describedby={checked ? `${id}-result` : undefined}>
                <legend className="text-sm font-semibold leading-snug text-zinc-900">
                  <span className="mr-1.5 font-mono text-xs text-zinc-400">{i + 1}.</span>
                  {q.question}
                  {q.type === "multi" ? <span className="ml-1 font-normal text-zinc-500">(choose all that apply)</span> : null}
                </legend>
                <div className="mt-3 flex flex-col gap-2">
                  {q.type === "single" || q.type === "multi"
                    ? q.choices.map((label, ci) => {
                        const multi = q.type === "multi";
                        const on = multi ? Array.isArray(r) && r.includes(ci) : r === ci;
                        const isAnswer = multi ? q.answer.includes(ci) : q.answer === ci;
                        return (
                          <label key={ci} className={choiceClass(checked, on, isAnswer)}>
                            <input
                              type={multi ? "checkbox" : "radio"}
                              name={id}
                              className="mt-0.5"
                              checked={on}
                              disabled={checked}
                              onChange={() =>
                                set(
                                  i,
                                  multi
                                    ? on
                                      ? (r as number[]).filter((v) => v !== ci)
                                      : [...(Array.isArray(r) ? r : []), ci]
                                    : ci
                                )
                              }
                            />
                            <span className="[overflow-wrap:anywhere]">{label}</span>
                          </label>
                        );
                      })
                    : null}
                  {q.type === "truefalse"
                    ? [true, false].map((value) => (
                        <label key={String(value)} className={choiceClass(checked, r === value, q.answer === value)}>
                          <input type="radio" name={id} className="mt-0.5" checked={r === value} disabled={checked} onChange={() => set(i, value)} />
                          <span>{value ? "True" : "False"}</span>
                        </label>
                      ))
                    : null}
                  {q.type === "number" ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Answer to question ${i + 1}`}
                        className="w-40 rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 disabled:bg-zinc-50"
                        value={typeof r === "string" ? r : ""}
                        disabled={checked}
                        onChange={(e) => set(i, e.target.value)}
                      />
                      {q.unit ? <span className="text-sm text-zinc-600">{q.unit}</span> : null}
                    </div>
                  ) : null}
                </div>
              </fieldset>
              {checked ? (
                <div id={`${id}-result`} className="space-y-2">
                  <p className={`text-sm font-semibold ${ok ? "text-emerald-800" : "text-red-800"}`}>
                    {ok ? "Correct." : isAnswered(q, r) ? `Not quite. Answer: ${answerText(q)}` : `Not answered. Answer: ${answerText(q)}`}
                  </p>
                  {q.explanation ? (
                    <p className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm leading-relaxed text-zinc-700">{q.explanation}</p>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>

      <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4">
        {checked ? (
          <>
            <p className="text-sm font-semibold text-zinc-900" role="status">
              Score: {correct} / {total}
            </p>
            <button type="button" onClick={reset} className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50">
              Try again
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={check}
              disabled={answered === 0}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-zinc-300"
            >
              Check answers
            </button>
            <p className="text-sm text-zinc-500">
              {answered} of {total} answered
            </p>
            {last ? (
              <p className="text-sm text-zinc-500 sm:ml-auto" data-selftest-last>
                {lastTime(last)}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function choiceClass(checked: boolean, on: boolean, isAnswer: boolean): string {
  const base = "flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm ";
  if (!checked) return base + (on ? "border-zinc-400 bg-zinc-50 text-zinc-900" : "border-zinc-200 bg-white text-zinc-800 hover:border-zinc-300");
  if (isAnswer) return base + "cursor-default border-emerald-400 bg-emerald-50 text-emerald-950";
  if (on) return base + "cursor-default border-red-300 bg-red-50 text-red-950";
  return base + "cursor-default border-zinc-100 bg-white text-zinc-500";
}
