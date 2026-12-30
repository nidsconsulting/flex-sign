import { createClient, type GopaasSignClient } from "@gopaas-sign/api-client";

const baseUrl = import.meta.env.VITE_API_BASE_URL ?? "";

export const api: GopaasSignClient = createClient({
  baseUrl,
  idempotencyKey: () =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `web-${Date.now()}-${Math.random().toString(16).slice(2)}`,
});
