/**
 * A CSV cell a spreadsheet won't run as a formula: a value that starts with = + - @ (ASCII or
 * full-width), a tab or a carriage return, after any leading spaces or other whitespace, gets a
 * leading apostrophe. Spreadsheets trim some leading whitespace and treat full-width signs as the
 * ASCII ones, so both count.
 */
export function defuseCsvFormula(v: string): string {
  return /^[\s　]*[=+\-@＝＋－＠]|^[\t\r]/.test(v) ? `'${v}` : v;
}
