import { readFileSync } from "node:fs";
import { join } from "node:path";

export const API_BASE =process.env.API_BASE_URL ?? "http://127.0.0.1:3000/api/v1";

/** Minimal PDF parseable by pdf-lib (1 blank page). */
export const MINIMAL_PDF = Buffer.from(
  `%PDF-1.4
1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj
2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj
3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj
xref
0 4
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
trailer<< /Size 4 /Root 1 0 R >>
startxref
190
%%EOF
`,
  "utf8",
);

export async function isApiLive(): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/openapi.json`);
    return res.ok;
  } catch {
    return false;
  }
}

export async function apiReq(
  path: string,
  init: RequestInit & { cookie?: string } = {},
): Promise<{ status: number; body: Record<string, unknown>; setCookie?: string }> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (init.cookie) headers.set("Cookie", init.cookie);
  if (
    ["POST", "PUT", "PATCH"].includes((init.method ?? "GET").toUpperCase()) &&
    !(init.body instanceof FormData)
  ) {
    headers.set("Idempotency-Key", crypto.randomUUID());
  }
  if (init.body instanceof FormData) {
    headers.set("Idempotency-Key", crypto.randomUUID());
  }
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  const setCookie =
    res.headers.getSetCookie?.()?.[0] ?? res.headers.get("set-cookie") ?? undefined;
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty */
  }
  return { status: res.status, body, setCookie };
}

export const MAILPIT_BASE = process.env.MAILPIT_URL ?? "http://127.0.0.1:8025";

/**
 * Code OTP envoyé par email au signataire (worker -> SMTP -> Mailpit) : on
 * interroge l'API de Mailpit jusqu'à l'arrivée du message.
 */
/** Sujets de l'email OTP dans les 7 langues (catalogues `emails`, langue du destinataire). */
const OTP_SUBJECTS = new Set(
  ["fr", "en", "de", "pt", "it", "es", "el"].map(
    (l) =>
      (
        JSON.parse(
          readFileSync(join(__dirname, "../../packages/i18n/locales", l, "emails.json"), "utf8"),
        ) as Record<string, string>
      )["otp.subject"],
  ),
);

export async function readOtpFromMailpit(email: string, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const query = encodeURIComponent(`to:"${email}"`);
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_BASE}/api/v1/search?query=${query}&limit=20`);
    if (res.ok) {
      const body = (await res.json()) as {
        messages?: Array<{ Subject?: string; Snippet?: string }>;
      };
      const otpMail = body.messages?.find((m) => OTP_SUBJECTS.has(m.Subject ?? ""));
      const code = /\b(\d{6})\b/.exec(otpMail?.Snippet ?? "")?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no OTP email for ${email} in Mailpit (${MAILPIT_BASE}) — worker running?`);
}

/**
 * `otp/request` puis `otp/verify` avec le code reçu par email. Renvoie les
 * en-têtes à joindre aux actions du signataire (secret d'accès de la session).
 */
export async function passOtp(
  sessionId: string,
  email: string,
): Promise<{ "X-Signing-Access": string }> {
  const requested = await apiReq(`/public/sessions/${sessionId}/otp/request`, {
    method: "POST",
    body: "{}",
  });
  if (requested.status >= 300) {
    throw new Error(`otp/request failed ${requested.status}: ${JSON.stringify(requested.body)}`);
  }
  const otp = await readOtpFromMailpit(email);
  const verified = await apiReq(`/public/sessions/${sessionId}/otp/verify`, {
    method: "POST",
    body: JSON.stringify({ otp }),
  });
  if (verified.status >= 300) {
    throw new Error(`otp/verify failed ${verified.status}: ${JSON.stringify(verified.body)}`);
  }
  return { "X-Signing-Access": String(verified.body.signing_access) };
}

export function sessionCookie(setCookie?: string): string | undefined {
  if (!setCookie) return undefined;
  const m = /(?:^|,)\s*session=([^;]+)/.exec(setCookie);
  return m ? `session=${m[1]}` : undefined;
}

export async function registerOrg(prefix: string): Promise<{
  email: string;
  password: string;
  cookie: string;
  organizationId: string;
  userId: string;
}> {
  const stamp = `${prefix}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  const email = `${stamp}@nids.fr`;
  const password = "testpassword12";
  const res = await apiReq("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email,
      password,
      organization_name: `Org ${stamp}`,
    }),
  });
  if (res.status >= 300) {
    throw new Error(`register failed ${res.status}: ${JSON.stringify(res.body)}`);
  }
  const cookie = sessionCookie(res.setCookie);
  if (!cookie) throw new Error("register missing session cookie");
  const user = res.body.user as { id: string; email: string };
  return {
    email,
    password,
    cookie,
    organizationId: String(res.body.organization_id),
    userId: user.id,
  };
}

export async function uploadPdf(cookie: string, filename = "test.pdf"): Promise<string> {
  const form = new FormData();
  form.append(
    "file",
    new Blob([MINIMAL_PDF], { type: "application/pdf" }),
    filename,
  );
  const res = await apiReq("/documents", {
    method: "POST",
    cookie,
    body: form,
  });
  if (res.status >= 300) {
    throw new Error(`upload failed ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return String(res.body.id);
}
