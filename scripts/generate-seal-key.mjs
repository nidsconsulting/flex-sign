#!/usr/bin/env node
// Génère une clé de scellement Ed25519 pour PLATFORM_ED25519_PRIVATE_KEY.
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().trim();
const der = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
const d = new Date();
const kid = `seal-${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

console.log(`PLATFORM_ED25519_PRIVATE_KEY="${pem.replace(/\r?\n/g, '\\n')}"`);
console.log(`PLATFORM_SEAL_KID=${kid}`);
console.log(`# Empreinte SHA-256 de la clé publique : ${createHash('sha256').update(der).digest('hex')}`);
