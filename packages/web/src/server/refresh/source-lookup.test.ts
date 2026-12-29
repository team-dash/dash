import { describe, expect, it } from "vitest";
import { sanitizeRefreshMessage } from "./failure.ts";
import { datasetSourceLookupRefs, storedLookupIdText } from "./source-lookup.ts";

describe("refresh source lookup detail", () => {
  it("keeps a lookup miss message after the sanitizer", () => {
    const text = [
      "Data source not found",
      "id 552ae8c73d5203b25407b5c38917ef92",
      "type string",
      "field sources dataSourceId",
      "owner found yes",
      "document unread",
      "scopes dataset personal:0b9d7eb262131c0c799d1fe041662244",
      "personal personal:0b9d7eb262131c0c799d1fe041662244",
      "unowned yes",
      "sample 53cab873774fe7834c76ac53959e62c2",
      "source personal:ea6381683cd35e6d330581c97e68d448",
    ].join(" ");
    expect(sanitizeRefreshMessage(text)).toBe(text);
  });

  it("names a stored object id without a dotted field", () => {
    expect(storedLookupIdText("552ae8c73d5203b25407b5c38917ef92")).toBe("552ae8c73d5203b25407b5c38917ef92");
    expect(
      datasetSourceLookupRefs({
        sources: [{ dataSourceId: "552ae8c73d5203b25407b5c38917ef92" }],
        spec: {
          sourceA: { dataSourceId: "552ae8c73d5203b25407b5c38917ef92" },
          sourceB: { dataSourceId: "871b2ff6fca3e20b3dae16e90f7b1137" },
        },
      }).map((ref) => ref.field),
    ).toEqual(["sources dataSourceId", "spec sourceA dataSourceId", "spec sourceB dataSourceId"]);
  });

  it("strips a dotted field name from a lookup miss", () => {
    expect(sanitizeRefreshMessage("Data source not found field sources.dataSourceId")).toBe(
      "Data source not found field [removed]",
    );
  });
});
