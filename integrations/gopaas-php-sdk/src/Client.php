<?php

declare(strict_types=1);

namespace GopaasSign;

use GuzzleHttp\Client as HttpClient;
use GuzzleHttp\Exception\GuzzleException;
use GuzzleHttp\Psr7\Utils;
use Psr\Http\Message\ResponseInterface;
use RuntimeException;

/**
 * Client REST GoPaaS Sign — base /api/v1.
 *
 * Authentification : Bearer clé API (gsk_…).
 * Mutations : header Idempotency-Key recommandé / obligatoire côté serveur.
 */
final class Client
{
    private HttpClient $http;
    private string $baseUrl;
    private string $apiKey;

    public function __construct(
        string $baseUrl,
        string $apiKey,
        ?HttpClient $http = null,
    ) {
        $this->baseUrl = rtrim($baseUrl, '/');
        $this->apiKey = $apiKey;
        $this->http = $http ?? new HttpClient([
            'base_uri' => $this->baseUrl . '/',
            'timeout' => 60,
            'http_errors' => false,
        ]);
    }

    /**
     * POST /documents — import PDF multipart.
     *
     * @return array<string, mixed>
     */
    public function uploadDocument(string $filePath, ?string $idempotencyKey = null): array
    {
        if (!is_readable($filePath)) {
            throw new RuntimeException("PDF non lisible : {$filePath}");
        }

        $response = $this->request('POST', 'api/v1/documents', [
            'multipart' => [
                [
                    'name' => 'file',
                    'contents' => Utils::tryFopen($filePath, 'r'),
                    'filename' => basename($filePath),
                    'headers' => ['Content-Type' => 'application/pdf'],
                ],
            ],
        ], $idempotencyKey);

        return $this->decodeJson($response);
    }

    /**
     * POST /signature-requests
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function createSignatureRequest(array $payload, ?string $idempotencyKey = null): array
    {
        $response = $this->request('POST', 'api/v1/signature-requests', [
            'json' => $payload,
        ], $idempotencyKey);

        return $this->decodeJson($response);
    }

    /**
     * POST /signature-requests/{id}/send
     *
     * @return array<string, mixed>
     */
    public function send(string $requestId, ?string $idempotencyKey = null): array
    {
        $response = $this->request(
            'POST',
            'api/v1/signature-requests/' . rawurlencode($requestId) . '/send',
            ['json' => new \stdClass()],
            $idempotencyKey,
        );

        return $this->decodeJson($response);
    }

    /**
     * GET /signature-requests/{id}
     *
     * @return array<string, mixed>
     */
    public function getStatus(string $requestId): array
    {
        $response = $this->request(
            'GET',
            'api/v1/signature-requests/' . rawurlencode($requestId),
        );

        return $this->decodeJson($response);
    }

    /**
     * GET /signature-requests/{id}/signed-document — corps binaire PDF.
     */
    public function downloadSignedPdf(string $requestId): string
    {
        $response = $this->request(
            'GET',
            'api/v1/signature-requests/' . rawurlencode($requestId) . '/signed-document',
        );
        $this->assertOk($response);

        return (string) $response->getBody();
    }

    /**
     * GET /signature-requests/{id}/evidence — ZIP ou JSON selon API.
     */
    public function downloadEvidence(string $requestId): string
    {
        $response = $this->request(
            'GET',
            'api/v1/signature-requests/' . rawurlencode($requestId) . '/evidence',
        );
        $this->assertOk($response);

        return (string) $response->getBody();
    }

    /**
     * POST /signature-requests/{id}/cancel
     *
     * @return array<string, mixed>
     */
    public function cancel(string $requestId, ?string $idempotencyKey = null): array
    {
        $response = $this->request(
            'POST',
            'api/v1/signature-requests/' . rawurlencode($requestId) . '/cancel',
            ['json' => new \stdClass()],
            $idempotencyKey,
        );

        return $this->decodeJson($response);
    }

    /**
     * @param array<string, mixed> $options
     */
    private function request(
        string $method,
        string $path,
        array $options = [],
        ?string $idempotencyKey = null,
    ): ResponseInterface {
        $headers = [
            'Authorization' => 'Bearer ' . $this->apiKey,
            'Accept' => 'application/json',
        ];
        if ($idempotencyKey !== null && $idempotencyKey !== '') {
            $headers['Idempotency-Key'] = $idempotencyKey;
        } elseif (in_array(strtoupper($method), ['POST', 'PUT', 'PATCH', 'DELETE'], true)) {
            $headers['Idempotency-Key'] = $this->newIdempotencyKey();
        }

        $options['headers'] = array_merge($headers, $options['headers'] ?? []);

        try {
            return $this->http->request($method, ltrim($path, '/'), $options);
        } catch (GuzzleException $e) {
            throw new RuntimeException('Erreur HTTP GoPaaS Sign : ' . $e->getMessage(), 0, $e);
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeJson(ResponseInterface $response): array
    {
        $this->assertOk($response);
        $raw = (string) $response->getBody();
        if ($raw === '') {
            return [];
        }
        $data = json_decode($raw, true);
        if (!is_array($data)) {
            throw new RuntimeException('Réponse JSON invalide');
        }

        return $data;
    }

    private function assertOk(ResponseInterface $response): void
    {
        $status = $response->getStatusCode();
        if ($status >= 200 && $status < 300) {
            return;
        }
        $body = (string) $response->getBody();
        throw new RuntimeException("GoPaaS Sign HTTP {$status}: {$body}");
    }

    private function newIdempotencyKey(): string
    {
        return bin2hex(random_bytes(16));
    }
}
