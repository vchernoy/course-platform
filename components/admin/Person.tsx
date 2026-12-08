import { nameOf, type PersonNames } from "@/lib/person-names";

/** An email with the person's name before it, when one is known (lib/person-names.ts). */
export function Person({ email, names, className }: { email: string; names: PersonNames; className?: string }) {
  const name = nameOf(names, email);
  return (
    <span className={className}>
      {name ? (
        <>
          <span data-person-name>{name}</span> <span className="text-zinc-500">·</span>{" "}
        </>
      ) : null}
      {email}
    </span>
  );
}
