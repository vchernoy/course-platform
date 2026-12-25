"use client";

/** Opens the browser's print dialog ("Save as PDF" there makes the file). Not printed itself. */
export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 print:hidden" data-print>
      Print or save as PDF
    </button>
  );
}
