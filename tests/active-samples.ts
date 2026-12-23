/** Calculators drawn by both renderers: on the server and in the browser (the admin's preview as you type). */
export const ACTIVE_SAMPLES: Record<string, string> = {
  prose: "# Проценты\n\nPlain **text** &mdash; &copy; &frac12;&nbsp;done, [a link](https://example.com/?a=1&b=2) and ~~old~~.\n\n![a picture](https://example.com/a.png)\n\n<b onclick=\"x()\">raw</b>",
  inputs: "```calc\ninput amount = 1000 in 0..100000\ninput rate = 5 in 0..20\nfinal = amount * (1 + rate / 100) ^ 10\n```\n\n:edit[Amount]{input=amount format=int} :slider[Rate]{input=rate step=1}\n\nAfter ten years **:value[final]{format=int}**.\n\n$$F = {{final}}$$",
  chart: "```calc\ninput stocks = 60 in 0..100\nbonds = 100 - stocks\n```\n\n:::pie[Portfolio]\n::slice[Stocks]{value=stocks}\n::slice[Bonds]{value=bonds color=3}\n:::",
  table: "```calc\ninput years = 3 in 1..30\nfn year(p) { p with { year: p.year + 1, balance: p.balance * 1.05 } }\ny0 = { year: 0, balance: 1000 }\n```\n\n:::table[By year]{from=y0 next=\"year(row)\" until=\"row.year >= years\" limit=31 format=int}\n::col[Year]{value=row.year}\n::col[Balance]{value=row.balance}\n:::",
  footnote: "Text[^1].\n\n- [ ] a task\n\n[^1]: A note.",
  crlf: "```calc\r\nx = 2\r\n```\r\n\r\n:value[x]\r\n",
  warning: "```calc\ninput x = 1 in [1, 2, 3]\n```\n\n:::select[X]{input=x}\n::option[One]{value=1}\n::option[Two]{value=2}\n:::",
  mistake: "```calc\ninput x = 1\ny = x +\n```\n\n:value[z]",
  tooLong: "Ж".repeat(64 * 1024 + 1),
};
