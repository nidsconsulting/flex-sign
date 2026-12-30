import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { config } from 'dotenv';
import { authenticator } from 'otplib';
import { openSecret } from '@gopaas-sign/server-runtime';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { IdentityService } from '../src/identity/identity.service';

/** Secret TOTP chiffré au repos (`v1:` + AES-256-GCM, DATA_ENCRYPTION_KEY). */

const RUN = `mfaenc${Date.now()}`;
const DATA_KEY = randomBytes(32);
const prisma = new PrismaService(ownerDb());
const identity = new IdentityService(prisma);
const savedKey = process.env.DATA_ENCRYPTION_KEY;

async function errorCode(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
}

function wrongCode(secret: string): string {
  const good = authenticator.generate(secret);
  return String((Number(good) + 500_000) % 1_000_000).padStart(6, '0');
}

async function userWithSession(name: string, data: { mfaSecretEncrypted?: string; mfaEnabled?: boolean } = {}) {
  const user = await prisma.user.create({
    data: { email: `${RUN}-${name}@mfa.test`, passwordHash: 'x', ...data },
  });
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: randomBytes(16).toString('hex'),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  return { userId: user.id, sessionId: session.id };
}

const stored = async (userId: string) =>
  (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).mfaSecretEncrypted;

beforeAll(async () => {
  await prisma.$connect();
});

afterEach(() => {
  process.env.DATA_ENCRYPTION_KEY = DATA_KEY.toString('base64');
});

afterAll(async () => {
  if (savedKey === undefined) delete process.env.DATA_ENCRYPTION_KEY;
  else process.env.DATA_ENCRYPTION_KEY = savedKey;
  await prisma.user.deleteMany({ where: { email: { contains: RUN } } });
  await prisma.$disconnect();
});

process.env.DATA_ENCRYPTION_KEY = DATA_KEY.toString('base64');

describe('secret TOTP chiffré', () => {
  it('mfaSetup stocke un secret « v1: » ; le code TOTP valide active la MFA', async () => {
    const { userId, sessionId } = await userWithSession('setup');
    const { secret, otpauth } = await identity.mfaSetup(userId);
    expect(otpauth).toContain(secret);

    const value = await stored(userId);
    expect(value).toMatch(/^v1:/);
    expect(value).not.toContain(secret);
    expect(openSecret(value!, DATA_KEY)).toBe(secret);

    expect(await errorCode(() => identity.mfaVerify(userId, sessionId, wrongCode(secret)))).toBe(
      'MFA_INVALID',
    );
    await expect(
      identity.mfaVerify(userId, sessionId, authenticator.generate(secret)),
    ).resolves.toEqual({ enabled: true });
  });

  it('mfaChallenge déchiffre le secret : code valide accepté, code faux refusé', async () => {
    const { userId, sessionId } = await userWithSession('challenge');
    const { secret } = await identity.mfaSetup(userId);
    await identity.mfaVerify(userId, sessionId, authenticator.generate(secret));

    expect(
      await errorCode(() => identity.mfaChallenge(userId, sessionId, wrongCode(secret))),
    ).toBe('MFA_INVALID');
    await expect(
      identity.mfaChallenge(userId, sessionId, authenticator.generate(secret)),
    ).resolves.toEqual({ verified: true });
  });

  it('valeur héritée en clair : refusée sur code faux sans être modifiée, acceptée puis rechiffrée', async () => {
    const legacy = authenticator.generateSecret();
    const { userId, sessionId } = await userWithSession('legacy', {
      mfaSecretEncrypted: legacy,
      mfaEnabled: true,
    });

    expect(
      await errorCode(() => identity.mfaChallenge(userId, sessionId, wrongCode(legacy))),
    ).toBe('MFA_INVALID');
    expect(await stored(userId)).toBe(legacy);

    await expect(
      identity.mfaChallenge(userId, sessionId, authenticator.generate(legacy)),
    ).resolves.toEqual({ verified: true });
    const value = await stored(userId);
    expect(value).toMatch(/^v1:/);
    expect(openSecret(value!, DATA_KEY)).toBe(legacy);

    // Le secret rechiffré reste utilisable.
    await expect(
      identity.mfaChallenge(userId, sessionId, authenticator.generate(legacy)),
    ).resolves.toEqual({ verified: true });
  });

  it('enrôlement hérité en clair (MFA pas encore active) : mfaVerify accepte puis rechiffre', async () => {
    const legacy = authenticator.generateSecret();
    const { userId, sessionId } = await userWithSession('legacy-setup', {
      mfaSecretEncrypted: legacy,
    });
    await expect(
      identity.mfaVerify(userId, sessionId, authenticator.generate(legacy)),
    ).resolves.toEqual({ enabled: true });
    const value = await stored(userId);
    expect(value).toMatch(/^v1:/);
    expect(openSecret(value!, DATA_KEY)).toBe(legacy);
  });

  it('sans DATA_ENCRYPTION_KEY : mfaSetup refuse (503), aucun secret écrit en clair', async () => {
    delete process.env.DATA_ENCRYPTION_KEY;
    const { userId } = await userWithSession('nokey');
    expect(await errorCode(() => identity.mfaSetup(userId))).toBe(
      'MFA_SECRET_STORAGE_UNAVAILABLE',
    );
    expect(await stored(userId)).toBeNull();
  });
});
