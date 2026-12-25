# #353 research: preserve validated referral attribution while a sales page is unavailable

**Review-gated evidence only. No referral eligibility, payout, cookie, checkout, access, or deployment behavior change.** The related content reliability issue says missing sales page must not freeze the customer; this report investigates the remaining click-attribution problem without weakening current tenant/visibility checks.

## Reproduced behavior

Actual `tests/referral-sales-page.spec.ts` plus the adjacent synthetic fragment (all mocks; no Clerk/Redis/Stripe calls). Tested isolated local base abd09ff0; all six relevant source/test files are byte-identical to main 9fe75488 (proxy, attribution, sales-page, visit, profile, original test). 23/23 tests pass, including four new characterization assertions. To reproduce, append the fragment to a disposable copy of the existing spec and run:

```sh
cat docs/evidence/referral-353-current-behavior.ts.txt >> tests/referral-sales-page.spec.ts
npx vitest run tests/referral-sales-page.spec.ts
```

These assertions characterize current behavior, not desired future regression results; do not append them permanently as policy.

| Case | Observed current behavior |
|---|---|
| Anonymous signed click on valid public course sales page; page source missing at later checkout/profile read | Valid referrer ignored while missing; same original cookie accepted when restored |
| Same click already validated and saved to authenticated profile before disappearance | Stored attribution remains under course slug; still returned without cookie |
| Signature minted while page missing (same key, code, epoch) | Byte-identical to a signature minted while page valid; stats ignored while missing; accepted upon restoration |
| Click for a page not yet designated as this course's sales page | Ignored before designation, accepted once it becomes the exact current page |

Last case is narrower than a transferred page: click signed for course A cannot be transferred to B (existing tests pass), but legacy signature alone does not prove the page was A's sales page when clicked. This contradicts the existing documented invariant in lib/referral-sales-page.ts:8–9 that a salesPage added or moved later never takes old clicks. It is a separate pre-existing correctness discrepancy from temporary outage loss: the comment or implementation must be reconciled. This refutes any assumption that a signed older touch proves historical eligibility. No production attack, payout, loss amount or real account was investigated.

## Why simply dropping the current page check is unsafe

`proxy.ts` derives salesPageKey from logical URL and course query parameter, then signs key/code/time before the page render. HMAC protects timestamp and identity from tampering; does not attest that page exists, was public, uniquely assigned to that course, or matched its customer. `trackSalesPageReferralVisit` checks those conditions for actual page tracking, and `cookieClicks` checks again when reading browser cookies. Existing stats path is intentionally best-effort; stats throttling or service unavailability does not make an otherwise valid click ineligible. Therefore using recorded stats as authoritative proof would lose legitimate visits too.

A signed-in profile stores verified referrer ID and timestamps under the course, without page metadata; once moved, disappearance does not affect the stored touch. Problem is unsynced anonymous (or not-yet-synced) browser touches. Removing only `salesPageOpenToAnyone`, or treating a missing/invalid source as successful validation, accepts v1 cookies for pages that may never have existed or been eligible. We should not change checkout matching or payment logic based on that evidence alone.

## Recommended next step: attest eligibility at visit time

1. Preserving v1 validation rules for compatibility until expiry retains the documented-invariant discrepancy for as long as legacy touch cookies remain eligible (cookie max age one year; actual referral window may be shorter). This is not an unconditional recommendation: decide whether to accept legacy ambiguity for the configured window or fail closed for legacy sales-page touches (which loses valid anonymous past attribution). Cannot infer past validity or upgrade old timestamps from current page state. Existing validated profile entries keep their established semantics; no retroactive payout/reassignment/migration. A fresh real visit after deployment can create a new v2 timestamp, never backdate the old one.
2. Add a distinct versioned server-issued touch attesting the visit passed current public/readable/page-course same-customer uniqueness checks. Sign in separate signature namespace including version, stable customer/offering identity, logical page identity, code, time. Preserve first/last independently among *verified* touches; an older unverified v1 first must not be elevated by a later v2 last. Define collision-free stable tenant/course identity (slug alone may be reused); record only required metadata, respect cookie byte/entry budget, reject malformed or downgraded proof. Code/self-referral/expiry/current referrer eligibility/new-account/checkout rules continue unchanged.
3. Attestation must be emitted to anonymous browser, not just to profile or counts in a background callback. Two candidate mechanisms: (a) move verification into actual proxy, if its Next runtime and content access support the same validated snapshot without dragging server-only dependency or per-request expensive source parse; (b) use a dedicated server redirect/validation route which checks canonical public page and same-customer relation on request, issues signed touch via Set-Cookie, then redirects to a server-generated safe local destination (preserve public mounted URL). Avoid client-trusted validation or open redirects. Page server components cannot be assumed to write response cookies; after() cannot change already sent headers. Pick mechanism only after actual Next request/cache/redirect/middleware lifecycle proof and security review. Legacy URLs and direct /p links remain usable; apply the explicitly approved legacy sales-page attribution policy during compatible rollout, keeping direct /p rules unchanged. 
4. At read/checkout, valid v2 proof keeps prior attribution if page temporarily unavailable while same stable tenant/course identity and all current offer/referrer eligibility pass. The permanent page deletion, intentional visibility/access change, sales page reassignment, and tenant removal scenarios are policy decisions: prior approved clicks arguably count (like persisted profile) but do not assume approval. If requirement is only temporary source failure, distinguish that from deliberate policy change; unknown identity fails closed. Never allow a proof for one customer to resolve another. Without v2 proof, apply the explicitly approved legacy policy (bounded v1 current validation or fail closed for ambiguous legacy sales-page touches); never grant benefit without eligible proof under that policy.
5. This must not impose new I/O on ordinary public cached pages or cause failed content edits to freeze enrollments. Stats counting remains independent from proof, and no new personal identifiers beyond required existing visit metadata. No new external request or persistent log of raw tokens. Existing cookie max age and privacy settings unchanged unless separate review.

## Tests for reviewed implementation

- True public click, then source unavailable, then recovery; both anonymous first/last and stored profile agree. Verify actual browser cookie response and mounted/canonical URL; valid time and original tenant remain fixed.
- Missing/private/draft/member-only/ambiguous/cross-customer page must never mint v2 proof; creating/moving page later cannot rehabilitate unverified old timestamp. Test slug reuse, page reassignment, permanent removal rules explicitly.
- Mixed v1/v2, malformed or tampered code/key/version/time, forged cookie, self-referral, window boundary and first/last order, duplicate touches, clock skew, cookie trimming. v1 direct course clicks remain supported; do not change discount/reward/payout calculations.
- Stats throttle/down, Clerk/Redis unavailable, anonymous and authenticated request; failure never blocks page; distinguish inability to validate from false validation; server-side only signing, safe relative redirect, safe mount/cache handling, no secret/user data in logs.
- Mock financial attribution tests, then actual supported local browser with synthetic non-paying fixture; no real payment, payout or production changes for research.

Separate unresolved #353 deletion of students.yaml or config: author/customer intent and fail-closed publishing policy require explicit review; preserving prior access may itself preserve revoked access. Do not make unrelated backup/access changes.

**Decision requested:** explicitly reconcile the documented no-retroactive-designation invariant with v1 compatibility (accept bounded legacy ambiguity or refuse ambiguous legacy touches), choose which historical eligibility to preserve (temporary missing only vs all already-approved visits within original identity), choose verified-touch transport and stable identity, then implement compatibility and adversarial tests. No simple existing-v1-only change can satisfy both preservation and validation; this research is ready for review, not approval to merge behavior.
