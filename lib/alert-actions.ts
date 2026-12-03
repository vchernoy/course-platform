"use server";

import { redirect } from "next/navigation";
import { isAnyOfferingOwner } from "@/lib/admin-auth";
import { sendAlert } from "@/lib/alerts";
import { getCurrentUserEmail } from "@/lib/authz";

/** "Send a test alert" on /admin: checks that Slack / email delivery is set up. */
export async function sendTestAlertAction(): Promise<void> {
  const email = await getCurrentUserEmail();
  if (!isAnyOfferingOwner(email)) redirect("/admin");
  const sent = await sendAlert({ title: "Test alert", details: { Note: "Sent from the admin page to check that alerts arrive. Nothing is wrong." } });
  redirect(`/admin?alert=${sent.length ? sent.join("+") : "none"}`);
}
