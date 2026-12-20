# End-to-end checkout test (Stripe sandbox)

`tests/e2e/checkout.e2e.ts` (#64) runs against a deployed **preview** that uses Stripe **sandbox**
keys. It:

1. signs in as the QA account (email + password, Clerk's sign-in page);
2. opens `/p/<offering>` and presses **Pay & enroll**;
3. pays on Stripe Checkout with the test card `4242 4242 4242 4242`;
4. checks the thanks page says "You're enrolled!" and the class opens;
5. refunds the payment through the Stripe API;
6. when a records token is given, checks that the enrollment and the refund records were written to
   the users source (`config/enrollments/…` and `config/refunds/…`).

It never touches live mode: the key must start with `sk_test_` or `rk_test_`, and the test stops
before paying unless the checkout is a `cs_test_` session.

## Running it

Run locally with `E2E_BASE_URL=https://<preview>.vercel.app … npm run test:e2e`.
Local runs skip when settings are missing or enrollment is unavailable.

In Actions, run [E2E checkout](../.github/workflows/e2e-stripe.yml) manually on the
default branch. Use the HTTPS origin of a reviewed Vercel preview. Confirm the project,
deployed commit, sandbox keys and isolated QA records source in Vercel before dispatch.
An origin ending in `.vercel.app` alone does not establish trust.

The workflow no longer runs on deployment events (#117). It checks out trusted code
and passes secrets only to the test step. Keep Vercel Git Fork Protection enabled and
review changes to workflows, test code and dependencies before authorizing deployments.
A missing setting or an unavailable payment button fails a requested run. When optional
records checks are skipped, a warning and the job summary identify the missing evidence.
A green PR build alone does not establish that checkout or refunds worked.

| Name | Kind | What |
| --- | --- | --- |
| `E2E_OFFERING_SLUG` | variable | A test offering with `enrollment.status: open` and an `amount` |
| `E2E_QA_EMAIL`, `E2E_QA_PASSWORD` | secrets | The QA account (password sign-in, no email code) |
| `E2E_STRIPE_SECRET_KEY` | secret | Sandbox secret or restricted key (checkout sessions: read; refunds: write) |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | secret | Only if preview deployments are protected |
| `E2E_RECORDS_REPO` | variable | `owner/name` of the users source the **preview** writes to (optional) |
| `E2E_RECORDS_TOKEN` | secret | Read-only contents token for that repo (optional) |

Point previews at a **test** users source, not the real one: each run writes one enrollment and one
refund record. Until the refund is deployed the QA account still has the class, and a requested CI rehearsal
will fail until access is revoked.
