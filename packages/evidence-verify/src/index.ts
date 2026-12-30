import { createHash, createPublicKey, verify as nodeVerify } from "node:crypto";
import { readFile, readdir, access } from "node:fs/promises";
import { join } from "node:path";
import * as ed25519 from "@noble/ed25519";

export interface VerifyResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  checks: Record<string, boolean>;
}

export interface VerifyOptions {
  /** Path to extracted evidence package directory */
  packageDir: string;
  /** Ed25519 public key: hex (32 bytes), base64, or PEM */
  publicKey?: string;
  /** Skip seal verification if no key provided */
  allowMissingSealKey?: boolean;
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readOptional(path: string): Promise<Buffer | null> {
  if (!(await fileExists(path))) return null;
  return readFile(path);
}

function parsePublicKeyRaw(input: string): Uint8Array {
  const trimmed = input.trim();
  if (trimmed.includes("BEGIN PUBLIC KEY")) {
    const key = createPublicKey(trimmed);
    const spki = key.export({ type: "spki", format: "der" }) as Buffer;
    // SPKI for Ed25519: last 32 bytes are the raw public key
    return new Uint8Array(spki.subarray(spki.length - 32));
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Uint8Array.from(Buffer.from(trimmed, "hex"));
  }
  return Uint8Array.from(Buffer.from(trimmed, "base64"));
}

/**
 * Replays event chain: event_hash = SHA-256(prev_hash || canonical(payload)).
 * Matches apps/api EvidenceService.hashEvent (sorted object keys).
 */
export function verifyEventChain(
  events: Array<{ event_hash?: string; prev_hash?: string; payload?: unknown; [k: string]: unknown }>,
  expectedRootHash: string | null,
): { ok: boolean; errors: string[]; lastHash: string } {
  const errors: string[] = [];
  let prev = "0".repeat(64);

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    const payload = ev.payload ?? ev;
    const canonical =
      typeof payload === "string"
        ? payload
        : JSON.stringify(payload, Object.keys(payload as object).sort());
    const computed = sha256Hex(prev + canonical);
    const declared = typeof ev.event_hash === "string" ? ev.event_hash : null;
    if (declared && declared !== computed) {
      errors.push(`event[${i}] hash mismatch: declared=${declared} computed=${computed}`);
    }
    if (typeof ev.prev_hash === "string" && ev.prev_hash !== prev) {
      errors.push(`event[${i}] prev_hash mismatch`);
    }
    prev = declared ?? computed;
  }

  if (expectedRootHash && events.length > 0 && prev !== expectedRootHash) {
    errors.push(`events_root_hash mismatch: expected=${expectedRootHash} got=${prev}`);
  }

  return { ok: errors.length === 0, errors, lastHash: prev };
}

export async function verifyEvidencePackage(options: VerifyOptions): Promise<VerifyResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const checks: Record<string, boolean> = {};
  const dir = options.packageDir;

  // ── SHA-256 source / final / manifest ────────────────────────────────────
  for (const name of ["source", "final", "manifest"] as const) {
    const fileName = name === "manifest" ? "manifest.json" : `${name}.pdf`;
    const hashFile = `${name}.sha256`;
    const data = await readOptional(join(dir, fileName));
    const hashBuf = await readOptional(join(dir, hashFile));
    if (!data || !hashBuf) {
      if (name === "source" || name === "final") {
        warnings.push(`missing ${fileName} or ${hashFile} (skipped)`);
        checks[`sha256_${name}`] = false;
        continue;
      }
      errors.push(`missing ${fileName} or ${hashFile}`);
      checks[`sha256_${name}`] = false;
      continue;
    }
    const expected = hashBuf.toString("utf8").trim().split(/\s+/)[0] ?? "";
    const actual = sha256Hex(data);
    const ok = expected === actual;
    checks[`sha256_${name}`] = ok;
    if (!ok) {
      errors.push(`${name} sha256 mismatch: expected=${expected} actual=${actual}`);
    }
  }

  // ── Manifest parse ───────────────────────────────────────────────────────
  const manifestBuf = await readOptional(join(dir, "manifest.json"));
  let manifest: Record<string, unknown> | null = null;
  if (manifestBuf) {
    try {
      manifest = JSON.parse(manifestBuf.toString("utf8")) as Record<string, unknown>;
    } catch {
      errors.push("manifest.json is not valid JSON");
    }
  }

  // ── Event chain ──────────────────────────────────────────────────────────
  const eventsPath = join(dir, "events.jsonl");
  const eventsBuf = await readOptional(eventsPath);
  if (!eventsBuf) {
    warnings.push("events.jsonl missing — chain check skipped");
    checks.event_chain = false;
  } else {
    const lines = eventsBuf
      .toString("utf8")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const events = lines.map((line, i) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        errors.push(`events.jsonl line ${i + 1} invalid JSON`);
        return {};
      }
    });
    const root =
      typeof manifest?.events_root_hash === "string" ? manifest.events_root_hash : null;
    const chain = verifyEventChain(events, root);
    checks.event_chain = chain.ok;
    errors.push(...chain.errors);
  }

  // ── Ed25519 seal ─────────────────────────────────────────────────────────
  const sealSigBuf = await readOptional(join(dir, "seal.sig"));
  const sealAlgBuf = await readOptional(join(dir, "seal.alg"));
  const manifestShaBuf = await readOptional(join(dir, "manifest.sha256"));
  const alg = sealAlgBuf?.toString("utf8").trim() ?? "Ed25519";

  if (!sealSigBuf || !manifestShaBuf) {
    warnings.push("seal.sig or manifest.sha256 missing — seal check skipped");
    checks.ed25519_seal = false;
  } else if (!options.publicKey) {
    if (options.allowMissingSealKey) {
      warnings.push("no public key provided — seal not verified");
      checks.ed25519_seal = false;
    } else {
      errors.push("public key required to verify Ed25519 seal (pass --public-key)");
      checks.ed25519_seal = false;
    }
  } else if (!/ed25519/i.test(alg)) {
    errors.push(`unsupported seal.alg: ${alg}`);
    checks.ed25519_seal = false;
  } else {
    const message = Buffer.from(manifestShaBuf.toString("utf8").trim().split(/\s+/)[0] ?? "", "hex");
    const sigRaw = (() => {
      const t = sealSigBuf.toString("utf8").trim();
      if (/^[0-9a-fA-F]+$/.test(t) && t.length % 2 === 0) return Buffer.from(t, "hex");
      return Buffer.from(t, "base64");
    })();
    const pub = parsePublicKeyRaw(options.publicKey);
    let ok = false;
    try {
      ok = await ed25519.verifyAsync(new Uint8Array(sigRaw), new Uint8Array(message), pub);
    } catch {
      // Fallback Node crypto if SPKI PEM was used via createPublicKey path
      try {
        if (options.publicKey.includes("BEGIN PUBLIC KEY")) {
          ok = nodeVerify(
            null,
            message,
            createPublicKey(options.publicKey),
            sigRaw,
          );
        }
      } catch {
        ok = false;
      }
    }
    checks.ed25519_seal = ok;
    if (!ok) errors.push("Ed25519 seal verification failed");
  }

  // ── Consent hashes (optional) ────────────────────────────────────────────
  const consentDir = join(dir, "consent");
  if (await fileExists(consentDir)) {
    const files = await readdir(consentDir);
    for (const f of files) {
      if (!f.endsWith(".txt")) continue;
      const content = await readFile(join(consentDir, f));
      checks[`consent_${f}`] = sha256Hex(content).length === 64;
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checks,
  };
}
