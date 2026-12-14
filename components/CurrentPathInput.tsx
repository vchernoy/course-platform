"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense } from "react";

/**
 * Hidden `return` field with the current page and its query (search terms, discount codes), so a
 * form can bring the user back to the same state.
 */
export function CurrentPathInput({ name = "return", fallback }: { name?: string; fallback: string }) {
  // A page served from the CDN cache (app/s-anon) renders without its query: there `fallback`
  // stands in until the browser fills in the real address.
  return (
    <Suspense fallback={<input type="hidden" name={name} value={fallback} />}>
      <CurrentPathValue name={name} fallback={fallback} />
    </Suspense>
  );
}

function CurrentPathValue({ name, fallback }: { name: string; fallback: string }) {
  const pathname = usePathname();
  const query = useSearchParams()?.toString();
  const value = pathname ? `${pathname}${query ? `?${query}` : ""}` : fallback;
  return <input type="hidden" name={name} value={value} />;
}
