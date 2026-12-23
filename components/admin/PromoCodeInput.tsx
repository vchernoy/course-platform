"use client";

import { useState } from "react";

/** No 0, 1, I or O, which are easy to mix up. 32 characters, so each is equally likely. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** A random code that is hard to guess, e.g. "K7QM2XWD9R". */
export function randomPromoCode(length = 10): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => ALPHABET[b % ALPHABET.length]).join("");
}

/** The promo code field of the discount form, with a button that fills in a random code. */
export function PromoCodeInput({ id }: { id: string }) {
  const [code, setCode] = useState("");
  return (
    <span className="flex gap-2">
      <input
        id={id}
        name="code"
        value={code}
        onChange={(e) => setCode(e.target.value)}
        maxLength={64}
        placeholder="WINTER10"
        autoCapitalize="characters"
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        className="min-w-0 flex-1 rounded border border-zinc-300 px-2 py-1 font-mono uppercase"
      />
      <button type="button" onClick={() => setCode(randomPromoCode())} className="rounded border border-zinc-300 bg-white px-3 py-1 text-zinc-800 hover:bg-zinc-50">
        Generate
      </button>
    </span>
  );
}
