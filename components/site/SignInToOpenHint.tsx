"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";

/**
 * On a 404 for a signed-out visitor: a private page shared with someone (#73) is "not found" until
 * they sign in with the email it was shared with. Shown on every 404, so it doesn't reveal whether a
 * private page exists. The link returns to the current same-site path after sign-in. Decided in the
 * browser: the 404 also renders for paths the Clerk middleware skips (e.g. /missing.png), where a
 * server-side auth() call would throw.
 */
export function SignInToOpenHint() {
  const { isLoaded, isSignedIn } = useAuth();
  const router = useRouter();
  if (!isLoaded || isSignedIn) return null;
  return (
    <p className="mt-3 text-sm text-zinc-600">
      If someone shared a private page with you,{" "}
      <Link
        href="/sign-in"
        onClick={(e) => {
          const here = window.location.pathname + window.location.search;
          if (!here.startsWith("/") || here.startsWith("//")) return;
          e.preventDefault();
          router.push(`/sign-in?redirect_url=${encodeURIComponent(here)}`);
        }}
        className="font-medium text-zinc-900 underline underline-offset-2"
      >
        sign in
      </Link>{" "}
      with the email they shared it with.
    </p>
  );
}
