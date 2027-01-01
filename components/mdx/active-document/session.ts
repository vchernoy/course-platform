/** The only place that hands a rendered document to the ActiveMD runtime, and the only one that knows its options. */
import { inspectInputs, mount, type Mounted } from "@vchernoy/active-runtime";
import { sameInputs, type InputMap } from "@/lib/active-inputs";

// Stored arrays may be heterogeneous. The runtime checks every value against
// its declared shape, domain and size before accepting a saved input.
type RuntimeInputs = ReturnType<Mounted["session"]["allInputValues"]>;
const options = (values?: InputMap | null) =>
  ({ locale: "en-US", ...(values ? { initialInputs: values as RuntimeInputs } : {}) });

/** Makes the document live, from these values instead of the author's if there are any. */
export const startSession = (doc: HTMLElement, values?: InputMap | null): Mounted => mount(doc, options(values));

/** A calculator that only calculates: no Reset, nothing saved or shared. */
export function startPlain(doc: HTMLElement): () => void {
  const live = startSession(doc);
  return () => live.destroy();
}

/** Authored defaults, inspected without mounting or cloning the visible block. */
export function authoredDefaults(doc: HTMLElement): InputMap {
  return inspectInputs(doc, options()).defaults;
}

/** Whether the block takes all these values unchanged, without mounting or cloning DOM. */
export function accepts(doc: HTMLElement, values: InputMap): boolean {
  const inspected = inspectInputs(doc, options(values));
  return inspected.accepted && sameInputs(inspected.values, values);
}

/** A session that can start again from other values, for the same listener. */
export function startRestartableSession(doc: HTMLElement, values: InputMap | null) {
  const original = doc.cloneNode(true) as HTMLElement;
  const authoredCopy = () => original.cloneNode(true) as HTMLElement;
  let live = startSession(doc, values);
  let onEdit: (changed: ReadonlySet<string>) => void = () => {};
  let unsubscribe = () => {};
  return {
    /** The document as the author wrote it. */
    authoredCopy,
    current: (): InputMap => live.session.allInputValues(),
    /** From now on the listener hears the reader's edits and Reset, but not the values that `restart` brings in. */
    listen(listener: typeof onEdit) {
      onEdit = listener;
      unsubscribe = live.session.subscribe(onEdit);
    },
    reset: () => live.resetInputs(),
    /** Without values: from the author's. */
    restart(next: InputMap | null) {
      unsubscribe();
      if (next) {
        // Reuse the same model and control validation as reload, including combined
        // array budgets. The replacement DOM comes exclusively from the authored copy.
        live.destroy();
        doc.replaceChildren(...Array.from(authoredCopy().childNodes));
        live = startSession(doc, next);
      } else {
        live.resetInputs();
      }
      unsubscribe = live.session.subscribe(onEdit);
    },
    destroy() {
      unsubscribe();
      live.destroy();
    },
  };
}
