<?php

/*
 * CI only. Proves that the production mail settings never send mail over an
 * unencrypted connection. Runs inside the app container (piped to `php`).
 *
 * 1. The production MAIL_URL (with require_tls=true) is pointed at a plain
 *    Mailpit that offers no STARTTLS: sending must fail.
 * 2. Control: the same server without require_tls accepts the mail, so the
 *    failure in step 1 really comes from require_tls.
 *
 * Prints only fixed RESULT lines and exception class names, never addresses,
 * credentials or exception messages.
 */

declare(strict_types=1);

use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\Mail;

require '/srv/vendor/autoload.php';
$app = require '/srv/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

$production = (string) config('mail.mailers.smtp.url');
if (! str_contains($production, 'require_tls=true')) {
    echo "RESULT production MAIL_URL has no require_tls=true\n";
    exit(1);
}

$plain = preg_replace('#^smtp://[^/?]+#', 'smtp://ppi2fa-mail-plain:1025', $production);

function ppi_send(string $url, string $subject) : ?string
{
    config(['mail.mailers.smtp.url' => $url]);
    Mail::purge('smtp');
    try {
        Mail::mailer('smtp')->raw('Fake test message.', function ($message) use ($subject) {
            $message->to('nobody@example.com')->subject($subject);
        });
        return null;
    } catch (Throwable $e) {
        return get_class($e);
    }
}

$error = ppi_send($plain, 'ppi must not arrive');
echo $error !== null ? "RESULT require_tls: refused ({$error})\n" : "RESULT require_tls: SENT WITHOUT TLS\n";

$control = preg_replace('#[?&]require_tls=true#', '', $plain);
$error = ppi_send($control, 'ppi control');
echo $error === null ? "RESULT control: sent\n" : "RESULT control: failed ({$error})\n";
