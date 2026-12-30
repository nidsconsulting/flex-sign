# Vérification hors plateforme d’un dossier de preuve

1. Décompresser l’export evidence.
2. `sha256sum source.pdf` == contenu de `source.sha256`.
3. Idem pour `final.pdf`.
4. `sha256sum manifest.json` == `manifest.sha256`.
5. Vérifier `seal.sig` avec la clé publique plateforme (`seal.alg`, `kid`).
6. Rejouer le chaînage dans `events.jsonl` ; dernier hash == `manifest.events_root_hash`.
7. Contrôler `consent/*.txt` vs `consent_text_sha256`.

Script de référence livré : [`packages/evidence-verify`](../../packages/evidence-verify/README.md).

```bash
pnpm --filter @gopaas-sign/evidence-verify build
pnpm --filter @gopaas-sign/evidence-verify start ./evidence-export \
  --public-key ./certs/platform-ed25519.pub.pem
```
