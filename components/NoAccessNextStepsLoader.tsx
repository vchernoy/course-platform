"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { NoAccessNextSteps } from "@/components/NoAccessNextSteps";
import { PLATFORM_SUPPORT_EMAIL } from "@/lib/brand";
import { offeringSlugFromPath } from "@/lib/no-access-path";
import { offeringNoAccessHelp, type NoAccessHelp } from "@/lib/no-access-actions";

const NONE: NoAccessHelp = { nextStep: null, contact: PLATFORM_SUPPORT_EMAIL };

/**
 * app/forbidden.tsx gets no route params, so the course comes from the address: on a course page
 * (`/offerings/<slug>/…`) the server says what may be offered for it; anywhere else, just the contact.
 */
export function NoAccessNextStepsLoader() {
  const slug = offeringSlugFromPath(usePathname());
  const [help, setHelp] = useState<{ slug: string; help: NoAccessHelp } | null>(null);

  useEffect(() => {
    if (!slug) return;
    let live = true;
    offeringNoAccessHelp(slug)
      .then((h) => live && setHelp({ slug, help: h }))
      .catch(() => live && setHelp({ slug, help: NONE }));
    return () => {
      live = false;
    };
  }, [slug]);

  if (!slug) return <NoAccessNextSteps help={NONE} />;
  // Nothing until the answer for this course arrives, so the contact line doesn't change under the reader.
  return help?.slug === slug ? <NoAccessNextSteps help={help.help} /> : null;
}
