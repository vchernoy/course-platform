"use client";

import { createContext, type ReactNode } from "react";

export const LegacyInputsPath = createContext<string | undefined>(undefined);

/** Only the server's validated page migration may identify a previous storage path. */
export function LegacyInputsProvider({ legacyPath, children }: { legacyPath?: string; children: ReactNode }) {
  return <LegacyInputsPath.Provider value={legacyPath}>{children}</LegacyInputsPath.Provider>;
}
