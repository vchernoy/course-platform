# Selling a course (semi-manual)

The first paid classes use a **Stripe Payment Link** plus a one-line `students.yaml` edit. Full automation (a Stripe webhook that grants access) is #21. Related: [Content layout](./content-layout.md), [Auth and visibility](./auth-and-visibility.md), [Content sources](./content-sources.md).

## Set up once per course

1. **Create the course** from the template (`npm run new-offering …`, see [Content layout](./content-layout.md#creating-a-course-from-the-template)) and fill in titles and dates.
2. **Create a Payment Link in Stripe:** Product catalog → add a product (e.g. "Investing foundations — Mar 2027", one-time price), then **Payment Links → New**.
   - Collect the customer's **email**; it is the address they must sign in with.
   - **After payment** → *Don't show confirmation page* → redirect to `https://course-platform.vchernoy.xyz/p/<slug>/thanks`.
   - Optional: allow promotion codes (discounts, later referral codes, #24).
3. **Publish the course page** in `offering.yaml`:
   ```yaml
   visibility: unlisted        # or public; unlisted pages are reachable by link but not indexed
   enrollment:
     status: open
     price: "$299"
     paymentUrl: https://buy.stripe.com/...
     note: "Includes recordings for 3 months after the last lesson."
   ```
   The page `/p/<slug>` shows the description, dates, syllabus and a **Pay & enroll · $299** button. Link to it from a promo site page (`/s/...`).

## For each payment

1. Stripe emails you the payment (and the buyer's email).
2. Add the buyer to `config/students.yaml` in the users repository:
   ```yaml
   - email: buyer@example.com
     offerings:
       - offering: spring-2027
         until: 2027-07-31
   ```
3. Commit and push; the site redeploys, and the buyer sees the course on their dashboard after signing in with that email.

To extend access, change `until`. To end it early, remove the line (or set a past date).

## Closing enrollment

Set `enrollment.status: closed` (the page then shows "Enrollment closed"), or `waitlist` with a `waitlistUrl` form link.
