import { describe, expect, it } from "vitest";
import { alertChannelLabels } from "../lib/alert-labels";

describe("alertChannelLabels", () => {
  it("reads the comma list the test alert redirects with", () => expect(alertChannelLabels("slack,email")).toEqual(["Slack", "email"]));
  it("reads an old `+` link, which the browser turns into a space", () => expect(alertChannelLabels("slack email")).toEqual(["Slack", "email"]));
  it("keeps one channel", () => expect(alertChannelLabels("email")).toEqual(["email"]));
  it("shows known channels only, never text from the link", () => {
    expect(alertChannelLabels("none")).toEqual([]);
    expect(alertChannelLabels("slack,Your account is locked")).toEqual(["Slack"]);
    expect(alertChannelLabels("constructor,__proto__")).toEqual([]);
  });
});
