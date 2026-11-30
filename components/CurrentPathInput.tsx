"use client";

import { usePathname } from "next/navigation";

/** Hidden `return` field with the current page, so a form can bring the user back to it. */
export function CurrentPathInput({ name = "return", fallback }: { name?: string; fallback: string }) {
  const pathname = usePathname();
  return <input type="hidden" name={name} value={pathname || fallback} />;
}
