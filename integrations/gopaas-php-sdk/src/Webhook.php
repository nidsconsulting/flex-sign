<?php

declare(strict_types=1);

namespace GopaasSign;

use RuntimeException;

/**
 * Vérification des webhooks GoPaaS Sign (HMAC-SHA256).
 *
 * En-têtes envoyés par le worker GoPaaS Sign :
 *   X-Gopaas-Sign-Signature = "sha256=<hex>" (HMAC-SHA256 de "{timestamp}.{rawBody}")
 *   X-Gopaas-Sign-Timestamp = timestamp Unix (secondes)
 *   X-Gopaas-Sign-Event-Id  = identifiant de l'événement (déduplication)
 * En PHP : $_SERVER['HTTP_X_GOPAAS_SIGN_SIGNATURE'], …_TIMESTAMP, …_EVENT_ID.
 */
final class Webhook
{
    public const HEADER_SIGNATURE = 'X-Gopaas-Sign-Signature';
    public const HEADER_TIMESTAMP = 'X-Gopaas-Sign-Timestamp';
    public const HEADER_EVENT_ID = 'X-Gopaas-Sign-Event-Id';

    /**
     * Vérifie la signature HMAC d'un webhook entrant.
     *
     * @param string $secret Secret endpoint (whsec_…)
     * @param string $timestamp Timestamp Unix (secondes) reçu dans le header
     * @param string $rawBody Corps brut de la requête HTTP
     * @param string $signatureHeader Valeur du header de signature (sha256=…)
     * @param int $toleranceSeconds Fenêtre anti-replay (défaut 300 s)
     */
    public static function verify(
        string $secret,
        string $timestamp,
        string $rawBody,
        string $signatureHeader,
        int $toleranceSeconds = 300,
    ): bool {
        if ($secret === '' || $signatureHeader === '') {
            return false;
        }

        if (!ctype_digit($timestamp)) {
            return false;
        }

        $ts = (int) $timestamp;
        $now = time();
        if (abs($now - $ts) > $toleranceSeconds) {
            return false;
        }

        $expected = self::sign($secret, $ts, $rawBody);
        $provided = self::normalizeSignature($signatureHeader);

        return hash_equals($expected, $provided);
    }

    /**
     * Calcule la signature attendue (utile pour tests / émetteurs).
     */
    public static function sign(string $secret, int $timestamp, string $rawBody): string
    {
        $mac = hash_hmac('sha256', $timestamp . '.' . $rawBody, $secret);

        return 'sha256=' . $mac;
    }

    /**
     * Vérifie ou lève une exception.
     *
     * @throws RuntimeException
     */
    public static function assertValid(
        string $secret,
        string $timestamp,
        string $rawBody,
        string $signatureHeader,
        int $toleranceSeconds = 300,
    ): void {
        if (!self::verify($secret, $timestamp, $rawBody, $signatureHeader, $toleranceSeconds)) {
            throw new RuntimeException('Signature webhook GoPaaS Sign invalide ou expirée');
        }
    }

    private static function normalizeSignature(string $header): string
    {
        $header = trim($header);
        if (str_starts_with(strtolower($header), 'sha256=')) {
            return 'sha256=' . substr($header, 7);
        }

        return 'sha256=' . $header;
    }
}
