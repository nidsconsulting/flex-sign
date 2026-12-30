import { z } from "zod";

// ─── Locales ─────────────────────────────────────────────────────────────────

export const SUPPORTED_LOCALES = ["fr", "en", "de", "pt", "it", "es", "el"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LocaleSchema = z.enum(SUPPORTED_LOCALES);

/** Normalize BCP47 / alias input (`gr` → `el`). Returns null if unsupported. */
export function normalizeLocale(input: string | null | undefined): SupportedLocale | null {
  if (!input) return null;
  const raw = input.trim().toLowerCase().replace("_", "-");
  const primary = raw.split("-")[0] ?? raw;
  if (primary === "gr") return "el";
  if ((SUPPORTED_LOCALES as readonly string[]).includes(primary)) {
    return primary as SupportedLocale;
  }
  return null;
}

// ─── Signature request state machine ─────────────────────────────────────────

export const SignatureRequestStatusSchema = z.enum([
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
]);
export type SignatureRequestStatus = z.infer<typeof SignatureRequestStatusSchema>;

export const SignatureRequestStatus = SignatureRequestStatusSchema.enum;

/** Allowed transitions (source → targets). Terminal states have empty arrays. */
export const SIGNATURE_REQUEST_TRANSITIONS: Record<
  SignatureRequestStatus,
  readonly SignatureRequestStatus[]
> = {
  draft: ["ready", "cancelled"],
  ready: ["sent", "cancelled"],
  sent: ["in_progress", "expired", "cancelled", "declined"],
  in_progress: ["finalizing", "declined", "expired", "cancelled"],
  finalizing: ["completed", "finalization_failed"],
  completed: [],
  declined: [],
  expired: [],
  cancelled: [],
  finalization_failed: ["finalizing", "cancelled"],
};

export function canTransition(
  from: SignatureRequestStatus,
  to: SignatureRequestStatus,
): boolean {
  return SIGNATURE_REQUEST_TRANSITIONS[from].includes(to);
}

// ─── Field types ─────────────────────────────────────────────────────────────

export const FieldTypeSchema = z.enum([
  "signature",
  "initials",
  "text",
  "name",
  "date",
  "checkbox",
]);
export type FieldType = z.infer<typeof FieldTypeSchema>;

export const FieldType = FieldTypeSchema.enum;

export const OrderingModeSchema = z.enum(["parallel", "sequential"]);
export type OrderingMode = z.infer<typeof OrderingModeSchema>;
/** @deprecated Prefer OrderingMode */
export const RecipientOrderingSchema = OrderingModeSchema;
export type RecipientOrdering = OrderingMode;

export const MembershipRoleSchema = z.enum(["owner", "admin", "member", "viewer"]);
export type MembershipRole = z.infer<typeof MembershipRoleSchema>;

// ─── API error shape ─────────────────────────────────────────────────────────

export const ApiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  request_id: z.string(),
  details: z.record(z.unknown()).default({}),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const ApiErrorCode = {
  VALIDATION_ERROR: "VALIDATION_ERROR",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  REQUEST_NOT_FOUND: "REQUEST_NOT_FOUND",
  DOCUMENT_NOT_FOUND: "DOCUMENT_NOT_FOUND",
  TEMPLATE_NOT_FOUND: "TEMPLATE_NOT_FOUND",
  CONFLICT: "CONFLICT",
  RATE_LIMITED: "RATE_LIMITED",
  IDEMPOTENCY_CONFLICT: "IDEMPOTENCY_CONFLICT",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;
export type ApiErrorCode = (typeof ApiErrorCode)[keyof typeof ApiErrorCode];

// ─── Idempotency helpers ─────────────────────────────────────────────────────

export const IdempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .describe("Opaque Idempotency-Key header value");

export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;

export interface IdempotencyLookup {
  organizationId: string;
  key: IdempotencyKey;
}

export interface IdempotencyStoredResponse {
  responseHash: string;
  responseStatus: number;
  responseBody?: unknown;
  createdAt: Date;
  expiresAt: Date;
}

export interface IdempotencyResult {
  hit: boolean;
  stored?: IdempotencyStoredResponse;
}

/** Header name for idempotent mutations (creations / send / finalize). */
export const IDEMPOTENCY_HEADER = "Idempotency-Key" as const;

// ─── Pagination ──────────────────────────────────────────────────────────────

export const CursorPageSchema = z.object({
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type CursorPage = z.infer<typeof CursorPageSchema>;

export function paginatedResponseSchema<T extends z.ZodTypeAny>(item: T) {
  return z.object({
    data: z.array(item),
    next_cursor: z.string().nullable(),
  });
}
