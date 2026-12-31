import Link from "next/link";

/** The top of the Enrollments page: where it is, the link to the Students table, and what the page holds. */
export function EnrollmentsHeading({ offering, title }: { offering: string; title: string }) {
  return (
    <>
      <p className="text-sm text-zinc-500">
        <Link href={`/admin/offerings/${offering}`} className="underline-offset-2 hover:underline">
          {title}
        </Link>{" "}
        / Enrollments
      </p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">Enrollments</h1>
      <p className="mt-1 text-sm">
        <Link href={`/admin/offerings/${offering}/students`} className="text-zinc-900 underline underline-offset-2">
          Try the new Students table
        </Link>{" "}
        <span className="text-zinc-500">: everyone in one list, with filters.</span>
      </p>
      <p className="mt-2 max-w-3xl text-sm text-zinc-600">
        Paid checkouts recorded by the Stripe webhook (<code>config/enrollments/</code>), refunds (
        <code>config/refunds/</code>) and students added by hand (<code>students.yaml</code>). New payments appear after the next
        deploy, about 15 minutes. Only owners can see this page.
      </p>
    </>
  );
}
