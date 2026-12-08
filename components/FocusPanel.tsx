"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * A result panel ("Message sent", an error) that takes the keyboard and screen-reader focus when it
 * appears, so the outcome of a form is announced and in view. Renders the same on the server.
 */
export function FocusPanel({ role, className, children, ...data }: { role: "status" | "alert"; className?: string; children: ReactNode } & Record<`data-${string}`, string>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div ref={ref} role={role} tabIndex={-1} className={`outline-none ${className ?? ""}`} {...data}>
      {children}
    </div>
  );
}
