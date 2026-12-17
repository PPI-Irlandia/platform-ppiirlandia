<?php

/*
 * PPI Irlandia start-up settings for 2FAuth. Runs on every container start,
 * after the database migrations (see start.sh).
 *
 * - Turns on encryption of stored 2FA secrets and switches off features that
 *   contact third parties or are not used (update check, SSO).
 * - Locks public registration as soon as one user (the first admin) exists.
 *   This is why one restart after creating the first admin is enough to lock
 *   registration even if the lock was undone (docs/setup.md).
 * - Makes sure exactly one personal access client exists, so API tokens keep
 *   working across cold starts.
 * - Purges sign-in and OTP logs older than the retention periods
 *   (AUTHENTICATION_LOG_RETENTION and OTP_LOG_RETENTION days). 2FAuth only
 *   purges them when an admin opens the logs, and the image has no scheduler.
 * - Deletes expired password reset tokens (they hold an email address) and
 *   expired cache rows (sign-in rate limit keys hold an email address and an
 *   IP address).
 *
 * It prints only setting names and counts, never personal data or secrets.
 * Any failure stops the container, so Cloud Run keeps the previous revision.
 */

declare(strict_types=1);

use App\Facades\Settings;
use App\Models\User;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Laravel\Passport\ClientRepository;

require '/srv/vendor/autoload.php';
$app = require '/srv/bootstrap/app.php';
$app->make(Kernel::class)->bootstrap();

function ppi_say(string $message) : void
{
    fwrite(STDOUT, 'ppi-setup: ' . $message . PHP_EOL);
}

$wanted = [
    'useEncryption'        => true,
    'checkForUpdate'       => false,
    'enableSso'            => false,
    'useSsoOnly'           => false,
    'storeIconsInDatabase' => true,
];

$userCount = User::count();
if ($userCount >= 1) {
    $wanted['disableRegistration'] = true;
}

foreach ($wanted as $name => $value) {
    if ((bool) Settings::get($name) !== $value) {
        Settings::set($name, $value);
        ppi_say(sprintf('%s set to %s', $name, var_export($value, true)));
    }
}

// Read back, so a silent failure cannot leave the service unprotected.
foreach ($wanted as $name => $value) {
    if ((bool) Settings::get($name) !== $value) {
        fwrite(STDERR, sprintf('ppi-setup: %s is not %s, refusing to start' . PHP_EOL, $name, var_export($value, true)));
        exit(1);
    }
}

ppi_say(sprintf(
    'users=%d, encryption=on, registration=%s',
    $userCount,
    (bool) Settings::get('disableRegistration') ? 'locked' : 'open (no user yet, service must stay private)'
));

// 2FAuth's api-guard uses the "users" provider (config/auth.php).
$clients = app(ClientRepository::class);
try {
    $clients->personalAccessClient('users');
} catch (RuntimeException $e) {
    $clients->createPersonalAccessGrantClient(config('app.name') . ' Personal Access Client', 'users');
    ppi_say('personal access client created');
}

foreach (['2fauth:purge-auth-log', '2fauth:purge-otp-log', 'auth:clear-resets'] as $command) {
    if (Artisan::call($command) !== 0) {
        fwrite(STDERR, sprintf('ppi-setup: %s failed' . PHP_EOL, $command));
        exit(1);
    }
}
ppi_say(sprintf(
    'logs purged (sign-in logs kept %s days, OTP logs kept %s days)',
    (string) config('2fauth.config.authLogRetentionTime'),
    (string) config('2fauth.config.otpLogRetentionTime')
));

$now = time();
$expired = 0;
foreach ([config('cache.stores.database.table') ?: 'cache', config('cache.stores.database.lock_table') ?: 'cache_locks'] as $table) {
    $expired += DB::table((string) $table)->where('expiration', '<', $now)->delete();
}
ppi_say(sprintf('expired reset tokens and %d expired cache rows deleted', $expired));
