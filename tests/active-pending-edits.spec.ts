import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPendingEdits } from "../components/mdx/active-document/pending-edits";
import type { InputMap, InputValue } from "../lib/active-inputs";

const map = (values: Record<string, InputValue>) => new Map(Object.entries(values));

/** A calculator with the inputs a, b and c, and what the browser has saved for it. */
function calculator() {
  const defaults = map({ a: 1, b: 2, c: [3] });
  const state = { page: new Map(defaults), stored: null as InputMap | null, full: false, saves: [] as (InputMap | null)[] };
  const edits = createPendingEdits({
    defaults,
    current: () => state.page,
    saved: () => state.stored,
    save(values) {
      state.saves.push(values);
      if (!state.full) state.stored = values;
      return !state.full;
    },
  });
  return { state, edits, edit(values: Record<string, InputValue>) {
    for (const [name, value] of Object.entries(values)) state.page.set(name, value);
    edits.add(Object.keys(values));
  } };
}

describe("unsaved edits of a calculator", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("are saved together, half a second after the last one", () => {
    const { state, edit } = calculator();
    edit({ a: 10 });
    vi.advanceTimersByTime(499);
    edit({ b: 20 });
    vi.advanceTimersByTime(499);
    expect(state.saves).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(state.saves).toEqual([map({ a: 10, b: 20, c: [3] })]);
    vi.runAllTimers();
    expect(state.saves).toHaveLength(1);
  });

  it("flush saves them at once and cancels the timer; without edits it does nothing", () => {
    const { state, edits, edit } = calculator();
    expect(edits.flush()).toBe(true);
    edit({ a: 10 });
    expect(edits.any()).toBe(true);
    expect(edits.flush()).toBe(true);
    expect(edits.any()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    edits.flush();
    expect(state.saves).toHaveLength(1);
  });

  it("keep what another tab saved in other inputs, and drop inputs that are gone", () => {
    const { state, edits, edit } = calculator();
    state.stored = map({ a: 100, b: 200, obsolete: 5 });
    edit({ a: 10 });
    edits.flush();
    expect(state.stored).toEqual(map({ a: 10, b: 200, c: [3] }));
  });

  it("clear the saved values when everything is the author's again", () => {
    const { state, edits, edit } = calculator();
    state.stored = map({ a: 100 });
    edit({ a: 1, c: [3] });
    edits.flush();
    expect(state.saves).toEqual([null]);
  });

  it("stay pending when saving fails, and go with the next edit", () => {
    const { state, edits, edit } = calculator();
    state.full = true;
    edit({ a: 10 });
    vi.runAllTimers();
    expect(edits.flush()).toBe(false);
    expect(edits.any()).toBe(true);
    state.full = false;
    edit({ b: 20 });
    vi.runAllTimers();
    expect(state.stored).toEqual(map({ a: 10, b: 20, c: [3] }));
    expect(edits.any()).toBe(false);
  });

  it("ignore computed values, but these still postpone the save of a pending edit", () => {
    const { state, edits, edit } = calculator();
    edits.add(["total"]);
    expect(edits.any()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    edit({ a: 10 });
    vi.advanceTimersByTime(300);
    edits.add(["total"]);
    vi.advanceTimersByTime(300);
    expect(state.saves).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(state.saves).toHaveLength(1);
  });

  it("kept inputs wait for the next edit or flush, without a timer", () => {
    const { state, edits } = calculator();
    state.page.set("b", 20);
    edits.keep(["a", "b"]);
    expect(vi.getTimerCount()).toBe(0);
    expect(edits.any()).toBe(true);
    edits.flush();
    expect(state.stored).toEqual(map({ a: 1, b: 20, c: [3] }));
  });

  it("drop forgets them and the timer", () => {
    const { state, edits, edit } = calculator();
    edit({ a: 10 });
    edits.drop();
    expect(vi.getTimerCount()).toBe(0);
    edits.flush();
    expect(state.saves).toEqual([]);
  });
});
