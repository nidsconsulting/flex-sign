import { createHash } from 'node:crypto';

/** SHA-256(prev_hash || canonical JSON with sorted keys). */
export function hashChainedEvent(
  prevHash: string,
  payload: Record<string, unknown>,
): string {
  const canonical = JSON.stringify(payload, Object.keys(payload).sort());
  return createHash('sha256').update(prevHash + canonical).digest('hex');
}
