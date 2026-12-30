import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyEventChain } from "./index.js";

describe("verifyEventChain", () => {
  it("accepts a consistent chain and root hash", () => {
    const prev0 = "0".repeat(64);
    const p1 = { type: "request.sent", id: "1" };
    const h1 = createHash("sha256")
      .update(prev0 + JSON.stringify(p1, Object.keys(p1).sort()))
      .digest("hex");
    const p2 = { type: "request.completed", id: "2" };
    const h2 = createHash("sha256")
      .update(h1 + JSON.stringify(p2, Object.keys(p2).sort()))
      .digest("hex");

    const result = verifyEventChain(
      [
        { event_hash: h1, prev_hash: prev0, payload: p1 },
        { event_hash: h2, prev_hash: h1, payload: p2 },
      ],
      h2,
    );
    expect(result.ok).toBe(true);
    expect(result.lastHash).toBe(h2);
  });

  it("detects tampering", () => {
    const result = verifyEventChain(
      [{ event_hash: "deadbeef", prev_hash: "0".repeat(64), payload: { a: 1 } }],
      "deadbeef",
    );
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});
