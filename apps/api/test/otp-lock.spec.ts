import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { join } from 'node:path';
import { config } from 'dotenv';

config({ path: join(__dirname, '../../../.env') });

import { PrismaService } from '../src/prisma/prisma.service';
import { ownerDb } from './helpers/owner-db';
import { PublicSigningService } from '../src/public-signing/public-signing.service';

const RUN = `otplock${Date.now()}`;
const prisma = new PrismaService(ownerDb());
const sent: string[] = [];
const queues = {
  enqueue: async (_q: string, _n: string, payload: { otp: string }) => {
    sent.push(payload.otp);
  },
};
const service = new PublicSigningService(prisma, queues as never, {} as never, {} as never);

let orgId: string;
let sessionId: string;

async function codeOf(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
    return undefined;
  } catch (e) {
    return (e as { getResponse(): { code: string } }).getResponse().code;
  }
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: { email: `${RUN}@otp.test`, passwordHash: 'x' },
  });
  const org = await prisma.organization.create({ data: { name: `Org ${RUN}` } });
  orgId = org.id;
  const req = await prisma.signatureRequest.create({
    data: { organizationId: org.id, createdBy: user.id, status: 'sent', ordering: 'parallel' },
  });
  const recipient = await prisma.recipient.create({
    data: {
      organizationId: org.id,
      signatureRequestId: req.id,
      name: 'Signer',
      email: `${RUN}-signer@otp.test`,
      orderIndex: 0,
    },
  });
  const session = await prisma.recipientSession.create({
    data: {
      organizationId: org.id,
      recipientId: recipient.id,
      tokenHash: RUN,
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  sessionId = session.id;
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: orgId } });
  await prisma.user.deleteMany({ where: { email: `${RUN}@otp.test` } });
  await prisma.$disconnect();
});

describe('verrouillage OTP', () => {
  it('5 OTP faux -> OTP_LOCKED au 5e ; le bon code est refusé ; un nouvel otp/request réarme', async () => {
    await service.requestOtp(sessionId);
    const good = sent[sent.length - 1];
    const wrong = good === '111111' ? '222222' : '111111';

    for (let i = 1; i <= 4; i++) {
      expect(await codeOf(() => service.verifyOtp(sessionId, wrong))).toBe('OTP_INVALID');
    }
    expect(await codeOf(() => service.verifyOtp(sessionId, wrong))).toBe('OTP_LOCKED');

    const locked = await prisma.recipientSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(locked.otpHash).toBeNull();
    expect(locked.otpAttempts).toBe(5);

    // Le bon code est refusé une fois verrouillé.
    expect(await codeOf(() => service.verifyOtp(sessionId, good))).toBe('OTP_LOCKED');

    // Nouvel otp/request : compteur remis à 0, le nouveau code est accepté.
    await service.requestOtp(sessionId);
    const fresh = await prisma.recipientSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(fresh.otpAttempts).toBe(0);
    const next = sent[sent.length - 1];
    expect(await codeOf(() => service.verifyOtp(sessionId, next))).toBeUndefined();
  });

  it('guesses concurrents : au plus 5 réservations, puis le bon code est refusé', async () => {
    await service.requestOtp(sessionId);
    const good = sent[sent.length - 1];
    const wrong = good === '111111' ? '222222' : '111111';
    const results = await Promise.all(
      Array.from({ length: 8 }, () => codeOf(() => service.verifyOtp(sessionId, wrong))),
    );
    expect(results.filter((c) => c === 'OTP_INVALID').length).toBe(4);
    expect(results.filter((c) => c === 'OTP_LOCKED').length).toBe(4);
    const row = await prisma.recipientSession.findUniqueOrThrow({ where: { id: sessionId } });
    expect(row.otpAttempts).toBe(5);
    expect(row.otpHash).toBeNull();
    expect(await codeOf(() => service.verifyOtp(sessionId, good))).toBe('OTP_LOCKED');
    expect(row.otpVerified).toBe(false);
  });
});
