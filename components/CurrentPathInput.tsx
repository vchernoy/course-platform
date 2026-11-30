"use client";

import { usePathname, useSearchParams } from "next/navigation";

/**
 * Hidden `return` field with the current page and its query (search terms, discount codes), so a
 * form can bring the user back to the same state.
 */
export function CurrentPathInput({ name = "return", fallback }: { name?: string; fallback: string }) {
  const pathname = usePathname();
  const query = useSearchParams()?.toString();
  const value = pathname ? `${pathname}${query ? `?${query}` : ""}` : fallback;
  return <input type="hidden" name={name} value={value} />;
}
