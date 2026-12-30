import { describe, expect, it, vi } from 'vitest';
import {
  bootstrapOrg,
  parseBootstrapArgs,
  reportResult,
  type BootstrapDeps,
} from '../src/cli/bootstrap-org';

const LINK = 'https://sign.test/activate?token=TOK';

function deps(over: Partial<BootstrapDeps> = {}): BootstrapDeps {
  return {
    findOwner: vi.fn(async () => null),
    emailTaken: vi.fn(async () => false),
    provision: vi.fn(async (i) => ({
      userId: 'u1',
      organizationId: 'o1',
      email: i.email,
    })),
    issueActivationLink: vi.fn(async () => LINK),
    ...over,
  };
}
const args = { name: 'Pilote', adminEmail: 'admin@pilote.test', locale: 'fr' };
const owner = { organizationId: 'o1', userId: 'u1', email: 'admin@pilote.test' };

describe('bootstrap-org', () => {
  it("crée organisation et propriétaire sans mot de passe, avec lien d'activation", async () => {
    const d = deps();
    const r = await bootstrapOrg(d, args);
    expect(r).toMatchObject({ status: 'created', activationLink: LINK });
    expect('password' in r).toBe(false);
    expect(d.provision).toHaveBeenCalledWith({
      email: 'admin@pilote.test',
      preferredLocale: 'fr',
      organizationName: 'Pilote',
    });
    expect(d.issueActivationLink).toHaveBeenCalledWith('u1');
  });

  it('relance : propriétaire non activé -> nouveau lien', async () => {
    const d = deps({
      findOwner: vi.fn(async () => ({ ...owner, activated: false })),
    });
    const r = await bootstrapOrg(d, args);
    expect(r).toMatchObject({ status: 'reissued', activationLink: LINK });
    expect(d.provision).not.toHaveBeenCalled();
    expect(d.issueActivationLink).toHaveBeenCalledWith('u1');
  });

  it('relance : propriétaire activé -> identifiants seulement', async () => {
    const d = deps({
      findOwner: vi.fn(async () => ({ ...owner, activated: true })),
    });
    const r = await bootstrapOrg(d, args);
    expect(r).toMatchObject({ status: 'exists', organizationId: 'o1' });
    expect('activationLink' in r).toBe(false);
    expect(d.provision).not.toHaveBeenCalled();
    expect(d.issueActivationLink).not.toHaveBeenCalled();
  });

  it('refuse un email existant non propriétaire', async () => {
    const d = deps({ emailTaken: vi.fn(async () => true) });
    await expect(bootstrapOrg(d, args)).rejects.toThrow(/existe déjà/);
    expect(d.provision).not.toHaveBeenCalled();
  });

  it('affiche le lien (créé / réémis) mais jamais pour un compte activé', () => {
    const out: string[] = [];
    const log = (l: string) => out.push(l);
    reportResult({ status: 'created', ...owner, activationLink: LINK }, log);
    expect(out.join(' ')).toContain(LINK);
    expect(out.join(' ')).toContain('7 jours');
    out.length = 0;
    reportResult({ status: 'exists', ...owner }, log);
    expect(out.join(' ')).not.toContain('activate');
  });

  it('analyse les arguments', () => {
    expect(
      parseBootstrapArgs(['--name', 'Pilote', '--admin-email', 'A@B.test']),
    ).toEqual({ name: 'Pilote', adminEmail: 'a@b.test', locale: 'fr' });
    expect(() => parseBootstrapArgs(['--name', 'x'])).toThrow(/Usage/);
  });
});
