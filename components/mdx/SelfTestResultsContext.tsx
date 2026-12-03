"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { SelfTestResult } from "@/lib/self-test-results";

/**
 * Where a lesson's self-tests save their scores (#18): the offering and page, and the student's last
 * results for this offering. Absent (e.g. admin preview, signed out): nothing is saved or shown.
 */
export type SelfTestScope = {
  offering: string;
  page: string;
  results: Record<string, SelfTestResult>;
  /** The server action (lib/self-test-actions.ts), passed in so this module stays client-only. */
  save: (input: { offering: string; page: string; id: string; score: number; total: number }) => Promise<boolean>;
};

const Ctx = createContext<SelfTestScope | null>(null);

export function SelfTestResultsProvider({ value, children }: { value: SelfTestScope; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSelfTestScope(): SelfTestScope | null {
  return useContext(Ctx);
}
