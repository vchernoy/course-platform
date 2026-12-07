import { describe, expect, it } from "vitest";
import { alertChannelLabels } from "../lib/alert-labels";

describe("alertChannelLabels", () => {
  it("reads the comma list the test alert redirects with", () => expect(alertChannelLabels("slack,email")).toEqual(["Slack", "email"]));
  it("reads an old `+` link, which the browser turns into a space", () => expect(alertChannelLabels("slack email")).toEqual(["Slack", "email"]));
  it("keeps one channel", () => expect(alertChannelLabels("email")).toEqual(["email"]));
});
