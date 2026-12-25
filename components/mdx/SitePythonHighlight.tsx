"use client";

import { useEffect, useRef } from "react";
import { enhanceSitePython } from "@/lib/site-python-client";
import { PYTHON_ASSET_PATH } from "@/lib/site-python-assets";

/** Inserted by the server compiler after an approved page's complete MDX, only if marked. */
export function SitePythonHighlight({ revision, language = "en" }: { revision: string; language?: "en" | "ru" }) {
  const anchor = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const article = anchor.current?.closest<HTMLElement>("article[data-site-python-host]");
    if (article) return enhanceSitePython(article);
  }, [revision]);
  return <a ref={anchor} href={`${PYTHON_ASSET_PATH}/notices.txt`} className="text-xs">{language === "ru" ? "Лицензии подсветки Python" : "Python syntax highlighting notices"}</a>;
}
