import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { validateResourcesContent } from "../lib/offering-resources";

describe("validateResourcesContent", () => {
  it("accepts local paths with underscores and dots in filename segments", () => {
    const map = validateResourcesContent({
      resources: {
        "worksheet-1": {
          type: "local",
          label: "Sheet",
          path: "worksheets/roth_worksheet.pdf",
        },
        "chart-a": {
          type: "local",
          label: "Chart",
          path: "charts/chart-v1.png",
        },
      },
    });
    assert.deepEqual(map["worksheet-1"], {
      type: "local",
      label: "Sheet",
      pathSegments: ["worksheets", "roth_worksheet.pdf"],
    });
    assert.deepEqual(map["chart-a"], {
      type: "local",
      label: "Chart",
      pathSegments: ["charts", "chart-v1.png"],
    });
  });

  it("accepts external entries", () => {
    const map = validateResourcesContent({
      resources: {
        ref: {
          type: "external",
          label: "Docs",
          url: "https://example.com/doc",
          warning: "Third-party site.",
        },
      },
    });
    assert.equal(map.ref!.type, "external");
    assert.equal((map.ref as { url: string }).url, "https://example.com/doc");
  });

  it("rejects parent-directory segments in asset path", () => {
    assert.throws(
      () =>
        validateResourcesContent({
          resources: {
            x: { type: "local", label: "L", path: "folder/../evil.pdf" },
          },
        }),
      /invalid segment/
    );
  });

  it("rejects non-http(s) urls", () => {
    assert.throws(
      () =>
        validateResourcesContent({
          resources: {
            x: { type: "external", label: "L", url: "javascript:alert(1)" },
          },
        }),
      /external url must be http/
    );
  });

  it("names the entry with a mistake, and doesn't show its address or key: they can hold a passcode", () => {
    const url = (address: string) => () => validateResourcesContent({ resources: { rec: { type: "external", label: "L", url: address } } });
    for (const address of ["zoom.us/rec/share/abc?pwd=S3cret99", "zoom:S3cret99", "S3cret99"]) {
      assert.throws(url(address), { message: 'resources.yaml: resources["rec"].url: external url must be http(s) and start with http:// or https://' });
    }
    const good = { type: "local", label: "L", path: "a.pdf" };
    assert.throws(() => validateResourcesContent({ resources: { rec: good, "recording:S3cret99": null } }), {
      message: "resources.yaml: invalid resources key (asset id) in entry 2: use lowercase letters, digits and hyphens, and a space after the colon",
    });
  });

  it("rejects invalid resources asset id key", () => {
    assert.throws(
      () =>
        validateResourcesContent({
          resources: {
            Bad_Key: { type: "local", label: "L", path: "a.pdf" },
          },
        }),
      /invalid resources key/
    );
  });

  it("rejects empty path segment (double slash)", () => {
    assert.throws(
      () =>
        validateResourcesContent({
          resources: {
            x: { type: "local", label: "L", path: "ok//bad.pdf" },
          },
        }),
      /empty segments/
    );
  });
});
