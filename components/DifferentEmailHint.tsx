/**
 * The most common reason a buyer can't open their course: they paid with another email than the
 * one they signed in with. Shown on the 403 page and on an empty dashboard.
 */
export function DifferentEmailHint({ email, what = "this course", className = "" }: { email?: string | null; what?: string; className?: string }) {
  return (
    <div className={`text-sm text-zinc-600 ${className}`} data-different-email-hint>
      {email ? (
        <p>
          You&apos;re signed in as <strong className="font-medium text-zinc-900">{email}</strong>.
        </p>
      ) : null}
      <p className={email ? "mt-1" : ""}>Bought {what} with a different email? Sign out and sign in with that email.</p>
    </div>
  );
}
