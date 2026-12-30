<?php

declare(strict_types=1);

namespace GopaasSign\Tests;

use GopaasSign\Webhook;

$autoload = dirname(__DIR__) . '/vendor/autoload.php';
if (is_readable($autoload)) {
    require_once $autoload;
} else {
    require_once dirname(__DIR__) . '/src/Webhook.php';
}

/**
 * Requête webhook réelle construite par le worker (voir tests/fixtures/worker-webhook.json).
 *
 * @return array{secret: string, timestamp: int, body: string, event_id: string, headers: array<string, string>}
 */
function workerWebhookFixture(): array
{
    $raw = file_get_contents(__DIR__ . '/fixtures/worker-webhook.json');
    if ($raw === false) {
        throw new \RuntimeException('fixture worker-webhook.json introuvable');
    }

    return json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
}

/**
 * Vérifie la fixture du worker en lisant les en-têtes par les constantes du SDK.
 * Fenêtre anti-replay ouverte : la fixture est datée.
 */
function verifyWorkerFixture(): bool
{
    $f = workerWebhookFixture();
    $headers = $f['headers'];
    foreach ([Webhook::HEADER_SIGNATURE, Webhook::HEADER_TIMESTAMP, Webhook::HEADER_EVENT_ID] as $name) {
        if (!array_key_exists($name, $headers)) {
            return false;
        }
    }
    $tolerance = abs(time() - $f['timestamp']) + 60;

    return $headers[Webhook::HEADER_EVENT_ID] === $f['event_id']
        && Webhook::verify(
            $f['secret'],
            $headers[Webhook::HEADER_TIMESTAMP],
            $f['body'],
            $headers[Webhook::HEADER_SIGNATURE],
            $tolerance,
        )
        && !Webhook::verify(
            $f['secret'],
            $headers[Webhook::HEADER_TIMESTAMP],
            $f['body'] . ' ',
            $headers[Webhook::HEADER_SIGNATURE],
            $tolerance,
        );
}

if (class_exists(\PHPUnit\Framework\TestCase::class)) {
    final class ClientTest extends \PHPUnit\Framework\TestCase
    {
        public function testVerifiesRealWorkerWebhook(): void
        {
            $this->assertSame('X-Gopaas-Sign-Signature', Webhook::HEADER_SIGNATURE);
            $this->assertSame('X-Gopaas-Sign-Timestamp', Webhook::HEADER_TIMESTAMP);
            $this->assertSame('X-Gopaas-Sign-Event-Id', Webhook::HEADER_EVENT_ID);
            $this->assertTrue(verifyWorkerFixture());
        }

        public function testWebhookSignAndVerify(): void
        {
            $secret = 'whsec_test_secret';
            $body = '{"type":"request.completed","data":{"request_id":"req_1"}}';
            $ts = (string) time();
            $sig = Webhook::sign($secret, (int) $ts, $body);

            $this->assertTrue(Webhook::verify($secret, $ts, $body, $sig));
            $this->assertFalse(Webhook::verify($secret, $ts, $body . 'x', $sig));
            $this->assertFalse(Webhook::verify('wrong', $ts, $body, $sig));
        }

        public function testWebhookRejectsStaleTimestamp(): void
        {
            $secret = 'whsec_test_secret';
            $body = '{}';
            $old = (string) (time() - 10_000);
            $sig = Webhook::sign($secret, (int) $old, $body);

            $this->assertFalse(Webhook::verify($secret, $old, $body, $sig, 300));
        }
    }
}

// Stub exécutable sans PHPUnit : php tests/ClientTest.php
if (PHP_SAPI === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    $secret = 'whsec_test_secret';
    $body = '{"ok":true}';
    $ts = (string) time();
    $sig = Webhook::sign($secret, (int) $ts, $body);
    assert(Webhook::verify($secret, $ts, $body, $sig) === true, 'verify ok');
    assert(Webhook::verify($secret, $ts, $body . '!', $sig) === false, 'tamper rejected');
    $stale = (string) (time() - 10_000);
    $staleSig = Webhook::sign($secret, (int) $stale, $body);
    assert(Webhook::verify($secret, $stale, $body, $staleSig, 300) === false, 'stale rejected');
    if (!defined(Webhook::class . '::HEADER_EVENT_ID') || !verifyWorkerFixture()) {
        fwrite(STDERR, "ClientTest stub FAILED: worker webhook fixture\n");
        exit(1);
    }
    echo "ClientTest stub OK\n";
}
