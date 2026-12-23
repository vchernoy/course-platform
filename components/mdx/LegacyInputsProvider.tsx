"use client";

import { createContext, type ReactNode } from "react";

import type { SharePage } from "../../lib/active-scenario";

export const ScenarioPage = createContext<SharePage | undefined>(undefined);
export const LegacyInputsPath = createContext<string | undefined>(undefined);
/** The signed-in reader's storage scope (lib/reader-scope.ts), for calculator values and reading marks; undefined on signed-out pages. */
export const InputsScope = createContext<string | undefined>(undefined);

/** Only the server's validated page migration may identify a previous storage path. */
export function LegacyInputsProvider({ legacyPath, share, scope, children }: {
  legacyPath?: string; share?: SharePage; scope?: string; children: ReactNode;
}) {
  return <InputsScope.Provider value={scope}><LegacyInputsPath.Provider value={legacyPath}>
    <ScenarioPage.Provider value={share}>{children}</ScenarioPage.Provider>
  </LegacyInputsPath.Provider></InputsScope.Provider>;
}
