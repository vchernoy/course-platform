"use client";

import { SignOutButton } from "@clerk/nextjs";

export function AccessDeniedSignOut() {
  return (
    <SignOutButton>
      <button
        type="button"
        className="mt-4 rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 shadow-sm hover:bg-zinc-50"
      >
        Sign out
      </button>
    </SignOutButton>
  );
}
