#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { verifyEvidencePackage } from "./index.js";

function usage(): never {
  console.log(`Usage:
  gopaas-evidence-verify <package-dir> [--public-key <hex|base64|pem-file>] [--allow-missing-key]

Vérifie SHA-256 (source/final/manifest), la chaîne d'événements et le sceau Ed25519.

Examples:
  pnpm --filter @gopaas-sign/evidence-verify dev ./evidence-export \\
    --public-key ./platform-ed25519.pub.pem
  node dist/cli.js ./evidence-export --public-key $(cat platform.hex)
`);
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    usage();
  }

  const packageDir = resolve(args[0]!);
  let publicKey: string | undefined;
  let allowMissingSealKey = false;

  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--allow-missing-key") {
      allowMissingSealKey = true;
    } else if (a === "--public-key") {
      const v = args[++i];
      if (!v) usage();
      const resolved = resolve(v);
      try {
        const buf = await readFile(resolved);
        publicKey = buf.toString("utf8");
      } catch {
        publicKey = v;
      }
    } else {
      console.error(`Unknown argument: ${a}`);
      usage();
    }
  }

  const result = await verifyEvidencePackage({
    packageDir,
    publicKey,
    allowMissingSealKey,
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
