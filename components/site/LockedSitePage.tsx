import Link from "next/link";
import type { UserGroup } from "@/lib/user-groups";

/**
 * What a reader without access sees on a members or group page (#47): the title, the first
 * paragraph, and how to get in. The page's content never reaches them.
 */
export function LockedSitePage({
  title,
  intro,
  locked,
  lockedFor,
  signInHref,
}: {
  title: string;
  intro?: string;
  locked: "sign-in" | "not-member";
  lockedFor?: UserGroup[];
  signInHref: string;
}) {
  const names = (lockedFor ?? []).map((g) => g.title);
  return (
    <article className="lesson-mdx" data-locked={locked}>
      <h1>{title}</h1>
      {intro ? <p>{intro}</p> : null}
      <div className="not-prose mt-6 rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-800">
        {locked === "sign-in" ? (
          <p>
            <Link href={signInHref} className="font-medium text-zinc-900 underline underline-offset-2">
              Sign in to read
            </Link>{" "}
            {names.length ? `(for ${names.join(" or ")}).` : "(free account)."}
          </p>
        ) : (
          <p>{names.length ? `This page is for ${names.join(" or ")}.` : "This page is for a group of readers you're not in."} If you think you should have access, sign in with the email you used to pay.</p>
        )}
      </div>
    </article>
  );
}
