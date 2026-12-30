<?php

declare(strict_types=1);

/**
 * Démo GS-018 : devis → signature → webhook → archivage.
 *
 * Usage :
 *   export GOPAAS_SIGN_BASE_URL=https://sign.gopaas.net
 *   export GOPAAS_SIGN_API_KEY=gsk_…
 *   export GOPAAS_SIGN_WEBHOOK_SECRET=whsec_…   # optionnel (mode simulate)
 *   php examples/quote-to-archive.php /chemin/devis.pdf
 */

require dirname(__DIR__) . '/vendor/autoload.php';

use GopaasSign\Client;
use GopaasSign\Webhook;

$baseUrl = getenv('GOPAAS_SIGN_BASE_URL') ?: 'http://127.0.0.1:3000';
$apiKey = getenv('GOPAAS_SIGN_API_KEY') ?: '';
$pdfPath = $argv[1] ?? null;

if ($apiKey === '' || $pdfPath === null || !is_readable($pdfPath)) {
    fwrite(STDERR, "Usage: GOPAAS_SIGN_API_KEY=… php quote-to-archive.php /path/devis.pdf\n");
    exit(1);
}

$client = new Client($baseUrl, $apiKey);
$archiveDir = sys_get_temp_dir() . '/gopaas-sign-archive-' . date('Ymd-His');
mkdir($archiveDir, 0700, true);

echo "== 1. Upload devis ==\n";
$doc = $client->uploadDocument($pdfPath);
echo "document_id={$doc['id']}\n";

echo "== 2. Création demande de signature ==\n";
$expires = (new DateTimeImmutable('+14 days'))->format(DateTimeInterface::ATOM);
$req = $client->createSignatureRequest([
    'document_id' => $doc['id'],
    'external_reference' => 'gopaas-devis-demo-' . time(),
    'ordering' => 'sequential',
    'expires_at' => $expires,
    'message' => 'Merci de signer le devis GoPaaS Sign.',
    'recipients' => [
        [
            'name' => 'Client Démo',
            'email' => getenv('DEMO_SIGNER_EMAIL') ?: 'signer@example.com',
            'locale' => 'fr',
            'order_index' => 0,
            'role_key' => 'client',
        ],
    ],
]);
$requestId = $req['id'];
echo "request_id={$requestId}\n";

echo "== 3. Envoi ==\n";
$sent = $client->send($requestId);
echo "status=" . ($sent['status'] ?? 'sent') . "\n";

echo "== 4. Polling statut (max 30 s, démo) ==\n";
$status = 'sent';
for ($i = 0; $i < 6; $i++) {
    $current = $client->getStatus($requestId);
    $status = (string) ($current['status'] ?? 'unknown');
    echo "  poll status={$status}\n";
    if (in_array($status, ['completed', 'declined', 'expired', 'cancelled'], true)) {
        break;
    }
    sleep(5);
}

echo "== 5. Simulation vérification webhook ==\n";
$secret = getenv('GOPAAS_SIGN_WEBHOOK_SECRET') ?: 'whsec_demo_local_only';
$payload = json_encode([
    'type' => 'request.completed',
    'data' => ['request_id' => $requestId, 'external_reference' => $req['external_reference'] ?? null],
], JSON_THROW_ON_ERROR);
$ts = (string) time();
$sig = Webhook::sign($secret, (int) $ts, $payload);
Webhook::assertValid($secret, $ts, $payload, $sig);
echo "webhook HMAC OK ({$sig})\n";

if ($status === 'completed') {
    echo "== 6. Archivage PDF + preuves ==\n";
    $pdf = $client->downloadSignedPdf($requestId);
    $evidence = $client->downloadEvidence($requestId);
    file_put_contents($archiveDir . '/signed.pdf', $pdf);
    file_put_contents($archiveDir . '/evidence.bin', $evidence);
    echo "Archivé dans {$archiveDir}\n";
} else {
    echo "== 6. Archivage différé (status={$status}) — relancer après signature ==\n";
    echo "  downloadSignedPdf / downloadEvidence quand status=completed\n";
}

echo "Terminé.\n";
