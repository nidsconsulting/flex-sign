import type { ApiError } from "@gopaas-sign/contracts";
import { IDEMPOTENCY_HEADER } from "@gopaas-sign/contracts";

export type FetchLike = typeof fetch;

export interface GopaasSignClientOptions {
  baseUrl: string;
  /** Bearer API key (`gsk_…`) or leave empty for cookie session. */
  apiKey?: string;
  fetch?: FetchLike;
  /** Default Idempotency-Key generator for mutating calls. */
  idempotencyKey?: () => string;
}

export interface RequestOptions {
  idempotencyKey?: string;
  /** Portail : secret d'accès rendu par `otp/verify`, envoyé dans `X-Signing-Access`. */
  signingAccess?: string;
  query?: Record<string, string | number | undefined | null>;
  signal?: AbortSignal;
}

export class GopaasSignApiError extends Error {
  readonly status: number;
  readonly body: ApiError;

  constructor(status: number, body: ApiError) {
    super(body.message || body.code);
    this.name = "GopaasSignApiError";
    this.status = status;
    this.body = body;
  }
}

export interface CreateSignatureRequestBody {
  document_id: string;
  template_version_id?: string | null;
  external_reference?: string | null;
  ordering?: "parallel" | "sequential";
  expires_at: string;
  message?: string;
  recipients: Array<{
    name: string;
    email: string;
    locale?: string;
    order_index: number;
    role_key?: string;
  }>;
  fields?: unknown[];
}

/**
 * Thin TypeScript fetch client stub matching docs/API.md (`/api/v1`).
 * Methods return raw JSON; harden/validation can wrap contracts later.
 */
export class GopaasSignClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly fetchImpl: FetchLike;
  private readonly idempotencyKey?: () => string;

  constructor(options: GopaasSignClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.apiKey = options.apiKey;
    // Bind fetch to globalThis — bare `fetch` as a method throws "Illegal invocation".
    this.fetchImpl =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.idempotencyKey = options.idempotencyKey;
  }

  // ─── Documents ─────────────────────────────────────────────────────────────

  uploadDocument(formData: FormData, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/documents", { body: formData, ...opts });
  }

  getDocument(id: string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/documents/${id}`, opts);
  }

  getDocumentContent(id: string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/documents/${id}/content`, opts);
  }

  /** PDF source (`application/pdf`), lu via l'API (pas d'URL S3 côté navigateur). */
  getDocumentFile(id: string, opts?: RequestOptions): Promise<Blob> {
    return this.request<Blob>("GET", `/documents/${id}/file`, {
      ...opts,
      responseType: "blob",
    });
  }

  // ─── Templates ─────────────────────────────────────────────────────────────

  createTemplate(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/templates", { body, ...opts });
  }

  listTemplates(opts?: RequestOptions) {
    return this.request<{ data: unknown[]; next_cursor: string | null }>(
      "GET",
      "/templates",
      opts,
    );
  }

  getTemplate(id: string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/templates/${id}`, opts);
  }

  createTemplateVersion(id: string, body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/templates/${id}/versions`, { body, ...opts });
  }

  getTemplateVersion(id: string, version: number | string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/templates/${id}/versions/${version}`, opts);
  }

  // ─── Signature requests ────────────────────────────────────────────────────

  createSignatureRequest(body: CreateSignatureRequestBody, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/signature-requests", { body, ...opts });
  }

  listSignatureRequests(opts?: RequestOptions) {
    return this.request<{ data: unknown[]; next_cursor: string | null }>(
      "GET",
      "/signature-requests",
      opts,
    );
  }

  getSignatureRequest(id: string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/signature-requests/${id}`, opts);
  }

  sendSignatureRequest(id: string, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/signature-requests/${id}/send`, {
      body: {},
      ...opts,
    });
  }

  cancelSignatureRequest(id: string, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/signature-requests/${id}/cancel`, {
      body: {},
      ...opts,
    });
  }

  remindSignatureRequest(id: string, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/signature-requests/${id}/remind`, {
      body: {},
      ...opts,
    });
  }

  /** PDF final signé (`application/pdf`). */
  getSignedDocument(id: string, opts?: RequestOptions): Promise<Blob> {
    return this.request<Blob>("GET", `/signature-requests/${id}/signed-document`, {
      ...opts,
      responseType: "blob",
    });
  }

  getEvidence(id: string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/signature-requests/${id}/evidence`, opts);
  }

  // ─── Webhooks & usage ──────────────────────────────────────────────────────

  createWebhookEndpoint(body: { url: string }, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/webhook-endpoints", { body, ...opts });
  }

  listWebhookEndpoints(opts?: RequestOptions) {
    return this.request<{ data: unknown[]; next_cursor: string | null }>(
      "GET",
      "/webhook-endpoints",
      opts,
    );
  }

  deleteWebhookEndpoint(id: string, opts?: RequestOptions) {
    return this.request<unknown>("DELETE", `/webhook-endpoints/${id}`, opts);
  }

  rotateWebhookSecret(id: string, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/webhook-endpoints/${id}/rotate-secret`, {
      body: {},
      ...opts,
    });
  }

  getUsage(opts?: RequestOptions) {
    return this.request<unknown>("GET", "/usage", opts);
  }

  // ─── Auth / org (session web) ──────────────────────────────────────────────

  authOptions(opts?: RequestOptions) {
    return this.request<{ signup_enabled: boolean }>("GET", "/auth/options", opts);
  }

  register(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/auth/register", { body, ...opts });
  }

  login(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/auth/login", { body, ...opts });
  }

  logout(opts?: RequestOptions) {
    return this.request<unknown>("POST", "/auth/logout", { body: {}, ...opts });
  }

  forgotPassword(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/auth/forgot-password", { body, ...opts });
  }

  resetPassword(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/auth/reset-password", { body, ...opts });
  }

  activateAccount(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/auth/activate", { body, ...opts });
  }

  /** Enrôlement MFA de l'utilisateur de la session (409 MFA_ALREADY_ENABLED si déjà active). */
  mfaSetup(opts?: RequestOptions) {
    return this.request<{ secret: string; otpauth: string }>("POST", "/auth/mfa/setup", {
      body: {},
      ...opts,
    });
  }

  /** Confirme l'enrôlement avec un code TOTP : active la MFA et vérifie la session. */
  mfaVerify(body: { token: string }, opts?: RequestOptions) {
    return this.request<{ enabled: boolean }>("POST", "/auth/mfa/verify", { body, ...opts });
  }

  /** Second facteur après `login` quand la réponse contient `mfa_required: true`. */
  mfaChallenge(body: { token: string }, opts?: RequestOptions) {
    return this.request<{ verified: boolean }>("POST", "/auth/mfa/challenge", { body, ...opts });
  }

  listOrganizations(opts?: RequestOptions) {
    return this.request<unknown>("GET", "/organizations/memberships", opts);
  }

  me(opts?: RequestOptions) {
    return this.request<unknown>("GET", "/auth/me", opts);
  }

  createOrganization(body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/organizations", { body, ...opts });
  }

  // ─── Public signing portal ─────────────────────────────────────────────────

  createPublicSession(body: { token: string }, opts?: RequestOptions) {
    return this.request<unknown>("POST", "/public/sessions", { body, ...opts });
  }

  requestPublicOtp(sessionId: string, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/public/sessions/${sessionId}/otp/request`, {
      body: {},
      ...opts,
    });
  }

  /**
   * Le corps attendu par l'API est `{ otp }` (code à 6 chiffres reçu par email).
   * `signing_access` est à renvoyer (option `signingAccess`) sur la vue, les
   * champs, `complete` et `decline` de cette session.
   */
  verifyPublicOtp(sessionId: string, body: { otp: string }, opts?: RequestOptions) {
    return this.request<{ verified: boolean; signing_access: string }>(
      "POST",
      `/public/sessions/${sessionId}/otp/verify`,
      { body, ...opts },
    );
  }

  getPublicRequest(sessionId: string, opts?: RequestOptions) {
    return this.request<unknown>("GET", `/public/sessions/${sessionId}/request`, opts);
  }

  /**
   * PDF à signer (`application/pdf`, `Cache-Control: no-store`), mêmes
   * conditions que `getPublicRequest` : passer `signingAccess` quand l'OTP est exigé.
   */
  getPublicDocument(sessionId: string, opts?: RequestOptions): Promise<Blob> {
    return this.request<Blob>("GET", `/public/sessions/${sessionId}/document`, {
      ...opts,
      responseType: "blob",
    });
  }

  submitPublicField(sessionId: string, fieldId: string, body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/public/sessions/${sessionId}/fields/${fieldId}`, {
      body,
      ...opts,
    });
  }

  completePublicSession(sessionId: string, body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/public/sessions/${sessionId}/complete`, {
      body,
      ...opts,
    });
  }

  declinePublicSession(sessionId: string, body: unknown, opts?: RequestOptions) {
    return this.request<unknown>("POST", `/public/sessions/${sessionId}/decline`, {
      body,
      ...opts,
    });
  }

  // ─── Internals ─────────────────────────────────────────────────────────────

  private buildUrl(path: string, query?: RequestOptions["query"]): string {
    const apiPath = `/api/v1${path.startsWith("/") ? path : `/${path}`}`;
    // Empty baseUrl → relative URL (Vite proxy / same origin).
    if (!this.baseUrl) {
      const qs = new URLSearchParams();
      if (query) {
        for (const [k, v] of Object.entries(query)) {
          if (v !== undefined && v !== null) qs.set(k, String(v));
        }
      }
      const q = qs.toString();
      return q ? `${apiPath}?${q}` : apiPath;
    }
    const url = new URL(apiPath, `${this.baseUrl.replace(/\/$/, "")}/`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private async request<T>(
    method: string,
    path: string,
    options: RequestOptions & { body?: unknown; responseType?: "json" | "blob" } = {},
  ): Promise<T> {
    const href = this.buildUrl(path, options.query);
    const asBlob = options.responseType === "blob";

    const headers: Record<string, string> = {
      Accept: asBlob ? "application/pdf" : "application/json",
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (options.signingAccess) {
      headers["X-Signing-Access"] = options.signingAccess;
    }

    const mutating = !["GET", "HEAD"].includes(method.toUpperCase());
    if (mutating) {
      const key = options.idempotencyKey ?? this.idempotencyKey?.();
      if (key) headers[IDEMPOTENCY_HEADER] = key;
    }

    let body: BodyInit | undefined;
    if (options.body instanceof FormData) {
      body = options.body;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }

    const res = await this.fetchImpl(href, {
      method,
      headers,
      body,
      signal: options.signal,
      credentials: "include",
    });

    if (!res.ok) {
      let errBody: ApiError;
      try {
        errBody = (await res.json()) as ApiError;
      } catch {
        errBody = {
          code: "INTERNAL_ERROR",
          message: res.statusText || "Request failed",
          request_id: "",
          details: {},
        };
      }
      throw new GopaasSignApiError(res.status, errBody);
    }

    if (res.status === 204) return undefined as T;
    if (asBlob) return (await res.blob()) as T;
    return (await res.json()) as T;
  }
}

export function createClient(options: GopaasSignClientOptions): GopaasSignClient {
  return new GopaasSignClient(options);
}
