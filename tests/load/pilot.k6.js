// GoPaaS Sign — test de charge léger du pilote (k6).
//
// Scénario par itération (clé API d'une organisation de TEST, jamais celle du
// pilote) : import du PDF → création de la demande → envoi.
// 30 itérations réparties sur 3 utilisateurs virtuels, soit 30 demandes en
// rafale (le pilote en prévoit ~10 par jour).
//
//   k6 run -e BASE_URL=https://sign-preprod.example \
//          -e API_KEY=gsk_… -e PDF_PATH=./devis.pdf tests/load/pilot.k6.js
//
// Sans k6 installé (le script et le PDF montés dans le conteneur) :
//   docker run --rm -i -v "$PWD:/work" -w /work grafana/k6 run \
//     -e BASE_URL=http://host.docker.internal:8480 -e API_KEY=gsk_… \
//     -e PDF_PATH=/work/devis.pdf tests/load/pilot.k6.js
//
// Variables :
//   BASE_URL   racine de l'instance, sans /api/v1 (obligatoire)
//   API_KEY    clé gsk_… de l'organisation de test (obligatoire)
//   PDF_PATH   PDF importé à chaque itération (obligatoire ; chemin lu par k6)
//   SIGNER_DOMAIN  domaine des adresses des signataires fictifs
//                  (défaut example.com : aucune boîte réelle ne reçoit l'invitation)
//
// Les demandes créées restent au statut « sent » dans l'organisation de test :
// les annuler ou supprimer l'organisation de test après la mesure.

import http from 'k6/http';
import { check, fail } from 'k6';

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/+$/, '');
const API_KEY = __ENV.API_KEY || '';
const PDF_PATH = __ENV.PDF_PATH || '';
const SIGNER_DOMAIN = __ENV.SIGNER_DOMAIN || 'example.com';

if (!BASE_URL || !API_KEY || !PDF_PATH) {
  throw new Error('BASE_URL, API_KEY et PDF_PATH sont obligatoires (-e VAR=…)');
}

// Lu une fois, dans le contexte d'initialisation.
const PDF = open(PDF_PATH, 'b');
const API = `${BASE_URL}/api/v1`;

export const options = {
  scenarios: {
    pilot: {
      executor: 'shared-iterations',
      vus: 3,
      iterations: 30,
      maxDuration: '5m',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<2000'],
    checks: ['rate==1'],
  },
};

// Idempotency-Key unique par mutation (format UUID v4).
function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function headers(extra) {
  return Object.assign(
    {
      Authorization: `Bearer ${API_KEY}`,
      Accept: 'application/json',
      'Idempotency-Key': uuid(),
    },
    extra || {},
  );
}

export default function () {
  const ref = `k6-pilot-${__VU}-${__ITER}-${Date.now()}`;

  // 1. Import du PDF (multipart).
  const upload = http.post(
    `${API}/documents`,
    { file: http.file(PDF, 'devis.pdf', 'application/pdf') },
    { headers: headers(), tags: { step: 'upload' } },
  );
  if (!check(upload, { 'upload 201': (r) => r.status === 201 })) {
    fail(`upload ${upload.status} ${upload.body}`);
  }
  const documentId = upload.json('id');

  // 2. Création de la demande.
  const expiresAt = new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString();
  const create = http.post(
    `${API}/signature-requests`,
    JSON.stringify({
      document_id: documentId,
      external_reference: ref,
      ordering: 'sequential',
      expires_at: expiresAt,
      message: 'Test de charge pilote',
      recipients: [
        {
          name: 'Signataire k6',
          email: `k6-${__VU}-${__ITER}@${SIGNER_DOMAIN}`,
          locale: 'fr',
          order_index: 0,
        },
      ],
    }),
    {
      headers: headers({ 'Content-Type': 'application/json' }),
      tags: { step: 'create' },
    },
  );
  if (!check(create, { 'create 201': (r) => r.status === 201 })) {
    fail(`create ${create.status} ${create.body}`);
  }
  const requestId = create.json('id');

  // 3. Envoi (invitations en file pour le worker).
  const send = http.post(`${API}/signature-requests/${requestId}/send`, '{}', {
    headers: headers({ 'Content-Type': 'application/json' }),
    tags: { step: 'send' },
  });
  check(send, {
    'send 2xx': (r) => r.status >= 200 && r.status < 300,
    'send status=sent': (r) => r.status < 300 && r.json('status') === 'sent',
  });
}
