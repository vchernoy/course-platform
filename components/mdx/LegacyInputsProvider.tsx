"use client";

import { createContext, type ReactNode } from "react";

import type { SharePage } from "../../lib/active-scenario";

export const ScenarioPage = createContext<SharePage | undefined>(undefined);
export const LegacyInputsPath = createContext<string | undefined>(undefined);

/** Only the server's validated page migration may identify a previous storage path. */
export function LegacyInputsProvider({ legacyPath, share, children }: { legacyPath?: string; share?: SharePage; children: ReactNode }) {
  return <LegacyInputsPath.Provider value={legacyPath}><ScenarioPage.Provider value={share}>{children}</ScenarioPage.Provider></LegacyInputsPath.Provider>;
}
