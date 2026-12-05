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

Locally: `E2E_BASE_URL=https://<preview>.vercel.app … npm run test:e2e`. In CI:
[`.github/workflows/e2e-stripe.yml`](../.github/workflows/e2e-stripe.yml) runs after each successful
Vercel preview deployment, or by hand (Actions → "E2E checkout" → Run, with the preview URL).
Without its settings the test is **skipped**, so the workflow stays green until it's set up.

| Name | Kind | What |
| --- | --- | --- |
| `E2E_OFFERING_SLUG` | variable | A test offering with `enrollment.status: open` and an `amount` |
| `E2E_QA_EMAIL`, `E2E_QA_PASSWORD` | secrets | The QA account (password sign-in, no email code) |
| `E2E_STRIPE_SECRET_KEY` | secret | Sandbox secret or restricted key (checkout sessions: read; refunds: write) |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | secret | Only if preview deployments are protected |
| `E2E_RECORDS_REPO` | variable | `owner/name` of the users source the **preview** writes to (optional) |
| `E2E_RECORDS_TOKEN` | secret | Read-only contents token for that repo (optional) |

Point previews at a **test** users source, not the real one: each run writes one enrollment and one
refund record. Until the refund is deployed the QA account still has the class, and the next run
skips with "already has this class".
