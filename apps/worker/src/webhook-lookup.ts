import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { checkResolvedAddress } from '@gopaas-sign/server-runtime';

export type Resolver = (
  hostname: string,
  options: LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address?: string | LookupAddress[],
  family?: number,
) => void;

const defaultResolver: Resolver = (hostname, options, callback) => {
  (dnsLookup as unknown as (h: string, o: LookupOptions, cb: unknown) => void)(
    hostname,
    { ...options, all: true },
    callback,
  );
};

/**
 * Lookup à passer à http(s).request : résout toutes les adresses, applique
 * checkResolvedAddress à CHACUNE (une seule adresse refusée suffit à rejeter),
 * puis ne renvoie que des adresses vérifiées. La connexion utilise l'adresse
 * renvoyée, donc pas de seconde résolution (anti DNS rebinding).
 */
export function createGuardedLookup(
  allowed: string[],
  resolver: Resolver = defaultResolver,
) {
  return (
    hostname: string,
    options: LookupOptions | number | undefined,
    callback: LookupCallback,
  ): void => {
    const opts: LookupOptions =
      typeof options === 'number' ? { family: options } : { ...(options ?? {}) };
    resolver(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!addresses || addresses.length === 0) {
        const e: NodeJS.ErrnoException = new Error(`ENOTFOUND ${hostname}`);
        e.code = 'ENOTFOUND';
        return callback(e);
      }
      for (const a of addresses) {
        const verdict = checkResolvedAddress(hostname, a.address, allowed);
        if (!verdict.ok) {
          const e: NodeJS.ErrnoException = new Error(verdict.code);
          e.code = verdict.code;
          return callback(e);
        }
      }
      if (opts.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };
}
