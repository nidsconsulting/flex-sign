# @gopaas-sign/evidence-verify

CLI TypeScript pour vérifier **hors plateforme** un dossier de preuve GoPaaS Sign (voir `docs/EVIDENCE.md`).

Contrôles :

1. **SHA-256** — `source.pdf` / `final.pdf` / `manifest.json` vs fichiers `*.sha256`
2. **Chaîne d’événements** — rejeu de `events.jsonl` ; dernier hash = `manifest.events_root_hash`
3. **Sceau Ed25519** — `seal.sig` sur l’empreinte `manifest.sha256` (`@noble/ed25519`)

## Installation

Depuis la racine du monorepo :

```bash
pnpm install
pnpm --filter @gopaas-sign/evidence-verify build
```

## Usage

```bash
# via tsx (dev)
pnpm --filter @gopaas-sign/evidence-verify dev ./chemin/evidence-export \
  --public-key ./certs/platform-ed25519.pub.pem

# via binaire compilé
node packages/evidence-verify/dist/cli.js ./chemin/evidence-export \
  --public-key <hex-64-chars|base64|chemin.pem>

# sans clé (SHA-256 + chaîne uniquement)
node packages/evidence-verify/dist/cli.js ./chemin/evidence-export --allow-missing-key
```

### Arguments

| Argument | Description |
|---|---|
| `<package-dir>` | Répertoire décompressé de l’export (contient `manifest.json`, etc.) |
| `--public-key` | Clé publique Ed25519 (fichier PEM, hex 32 octets, ou base64) |
| `--allow-missing-key` | N’échoue pas si aucune clé n’est fournie (sceau non vérifié) |

### Code de sortie

- `0` — toutes les vérifications obligatoires OK
- `1` — au moins une erreur
- `2` — usage incorrect

La sortie stdout est un JSON `{ ok, errors, warnings, checks }`.

## Structure attendue du package

```text
evidence-export/
├── source.pdf
├── source.sha256
├── final.pdf
├── final.sha256
├── manifest.json
├── manifest.sha256
├── events.jsonl
├── seal.sig
├── seal.alg          # Ed25519
└── consent/          # optionnel
```

## API programmatic

```ts
import { verifyEvidencePackage } from "@gopaas-sign/evidence-verify";

const result = await verifyEvidencePackage({
  packageDir: "./evidence-export",
  publicKey: process.env.PLATFORM_ED25519_PUBLIC_KEY,
});
```
