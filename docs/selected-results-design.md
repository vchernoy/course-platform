# Did the shared result change?

Design only. [Run the offline prototype](selected-results-prototype.ts) with
`npx vitest run tests/selected-results-prototype.spec.ts`. The application
still accepts the existing v1 and v2 links. No runtime code reads this metadata.

## Author decision

Consider a future `scenario="loan" results="payment,totalInterest"` fence.
Each name must identify one public numeric result that is always shown in the
calculator and has one explicit format. Resolve names **from the reviewed
document only**. Reject ambiguous formats, inputs, hidden bindings, unbounded
expressions, conditional results, text, records, lists and private data. Require
a new scenario ID if the meaning or units change. The prototype takes the
already approved list of bindings directly, without parsing an article.

## One optional comparison per calculator

A future versioned fragment could add two SHA-256 digests encoded as unpadded
Base64URL. Preserve v2 compatibility by giving the new payload a distinct
version. Reject malformed payloads. Keep the 2,048-character URL limit and
offer an explicit option to share without result comparison if needed.

1. Sort up to eight distinct bindings by ASCII name. Hash the UTF-8 JSON array
   containing the formatter version and sorted name/format pairs.
2. Reuse Calc's formatter with a fixed en-US locale. Compare displayed precision
   including normalized negative zero and percent scaling. Accept `int` or
   `fixed:N`, `pct:N`, `percent:N` with 0–6 decimal places. Hash the UTF-8 JSON
   array containing the schema digest and ordered formatted strings. A sub-cent
   change that leaves the displayed payment unchanged counts as a match.
3. Include only those digests alongside the usual scenario fields. Review the
   exact outgoing snapshot before copying. Discard stale asynchronous work if
   any input, revision or calculator changes.

## Recipient

Keep existing public-page, unique scenario ID and exact input validation.
Recompute locally from the accepted temporary snapshot before any reader edit.
Use the first applicable row.

| Condition | Message or action |
| --- | --- |
| Invalid target or inputs | Reject the whole scenario |
| Missing result, evaluation error, new list or precision | Comparison unavailable. Show the existing revision notice |
| Different selected results | Prominent warning that one or more selected results differ |
| Different model or data, same results | Selected results still match at displayed precision |
| Article revision only | Article changed. Selected results still match |
| All match | Ordinary temporary scenario banner |

An old link with no comparison retains its existing behavior. A matching digest
says nothing about unselected outputs. Anyone can forge a fragment or guess
low-entropy results from hashes. Restrict this to non-sensitive public examples,
never use it for authorization, and never send fragments or digests to analytics,
server logs or storage. Validate browser formatter parity before rollout.

### Wire experiment

The Node-only example uses `#state=3.<v2-body>.<schema>.<results>`. Two
43-character Base64URL strings and two separators cost 88 URL characters.
The recipient checks canonical encoding, origin-relative length, article path
and stable calculator ID before invoking a trusted host callback. The callback
must validate all inputs on an isolated mount using the same controls as the
recipient. Any partial restore fails before comparison. The tests exercise
both sender and receiver on a mortgage example.

Keep production on v2 until a reviewed public output list can be guaranteed
at authoring time and Node and browser formatting agree across supported locales.
The current prototype cannot determine if a named Calc output is displayed
unconditionally. A forced v3 upgrade would also reject some valid v2 links near
the length limit on older clients.
