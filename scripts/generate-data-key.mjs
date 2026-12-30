#!/usr/bin/env node
// Génère DATA_ENCRYPTION_KEY : 32 octets aléatoires en base64 (AES-256-GCM,
// chiffrement au repos des secrets de webhook et des secrets TOTP).
// À coller dans <env>.env ; une clé par environnement ; copie de secours hors
// serveur (docs/RUNBOOK.md §16). Perdue : secrets chiffrés irrécupérables.
import { randomBytes } from 'node:crypto';

console.log(`DATA_ENCRYPTION_KEY=${randomBytes(32).toString('base64')}`);
