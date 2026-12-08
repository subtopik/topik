import { expect, test } from "vite-plus/test";
import { collectMetadataEdits } from "./metadata";

test.each(["constructor", "toString", "hasOwnProperty", "valueOf"])(
  "a mapping key named %s is added and removed like any other",
  (key) => {
    const added: Record<string, unknown> = {};
    collectMetadataEdits(added, "labels", { one: "old" }, { one: "old", [key]: "x" });
    expect(added).toEqual({ [`labels/${key}`]: "x" });

    const removed: Record<string, unknown> = {};
    collectMetadataEdits(removed, "labels", { one: "old", [key]: "x" }, { one: "old" });
    expect(removed).toEqual({ [`labels/${key}`]: undefined });
    expect(Object.keys(removed)).toEqual([`labels/${key}`]);
  },
);
