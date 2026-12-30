import { describe, expect, it } from "vitest";
import {
  SIGNATURE_REQUEST_TRANSITIONS,
  SignatureRequestStatus,
  canTransition,
  type SignatureRequestStatus as Status,
} from "@gopaas-sign/contracts";

describe("contracts signature request state machine", () => {
  it("exposes all statuses from the schema enum", () => {
    const statuses = Object.keys(SIGNATURE_REQUEST_TRANSITIONS) as Status[];
    expect(statuses.sort()).toEqual(
      [
        "draft",
        "ready",
        "sent",
        "in_progress",
        "finalizing",
        "completed",
        "declined",
        "expired",
        "cancelled",
        "finalization_failed",
      ].sort(),
    );
  });

  it("allows the happy path via canTransition", () => {
    const path: Status[] = [
      SignatureRequestStatus.draft,
      SignatureRequestStatus.ready,
      SignatureRequestStatus.sent,
      SignatureRequestStatus.in_progress,
      SignatureRequestStatus.finalizing,
      SignatureRequestStatus.completed,
    ];
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i]!, path[i + 1]!)).toBe(true);
    }
  });

  it("marks terminal states with no outgoing transitions", () => {
    for (const terminal of ["completed", "declined", "expired", "cancelled"] as Status[]) {
      expect(SIGNATURE_REQUEST_TRANSITIONS[terminal]).toEqual([]);
      expect(canTransition(terminal, SignatureRequestStatus.sent)).toBe(false);
    }
  });

  it("allows cancel from early and in-flight states", () => {
    expect(canTransition("draft", "cancelled")).toBe(true);
    expect(canTransition("ready", "cancelled")).toBe(true);
    expect(canTransition("sent", "cancelled")).toBe(true);
    expect(canTransition("in_progress", "cancelled")).toBe(true);
    expect(canTransition("finalization_failed", "cancelled")).toBe(true);
  });

  it("allows controlled retry after finalization_failed", () => {
    expect(canTransition("finalizing", "finalization_failed")).toBe(true);
    expect(canTransition("finalization_failed", "finalizing")).toBe(true);
  });

  it("rejects illegal jumps", () => {
    expect(canTransition("draft", "completed")).toBe(false);
    expect(canTransition("ready", "in_progress")).toBe(false);
    expect(canTransition("completed", "cancelled")).toBe(false);
  });
});
