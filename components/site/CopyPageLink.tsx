"use client";

import { useEffect, useRef, useState } from "react";

export function CopyPageLink({ path, language }: { path: string; language: "en" | "ru" }) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  const field = useRef<HTMLInputElement>(null);
  const ru = language === "ru";
  useEffect(() => {
    if (status === "manual") {
      field.current?.focus();
      field.current?.select();
    }
    if (status === "copied") {
      const timer = window.setTimeout(() => setStatus("idle"), 2500);
      return () => window.clearTimeout(timer);
    }
  }, [status]);

  const label = ru ? "Копировать ссылку" : "Copy link";
  const message = status === "copied" ? (ru ? "Скопировано" : "Copied") : "";
  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.origin + path);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }
  return (
    <>
      <button type="button" aria-label={label} onClick={copy} className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-md px-2 text-blue-700 hover:underline">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.8M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.8-1.8"/>
        </svg>
        {message || label}
      </button>
      <span role="status" className="sr-only">{message}</span>
      {status === "manual" && (
        <label className="w-full">
          {ru ? "Скопируйте ссылку вручную" : "Copy the link manually"}
          <input ref={field} readOnly value={window.location.origin + path} onClick={e => e.currentTarget.select()}
            className="mt-1 block w-full rounded border border-zinc-400 bg-white p-2 text-base text-zinc-900" />
        </label>
      )}
    </>
  );
}
