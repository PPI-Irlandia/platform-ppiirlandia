<?php
/*
 * Reads TWOFAUTH_CONFIG, the one Secret Manager secret that holds the four
 * 2FAuth secrets as a JSON object:
 *
 *   {"appKey": "...", "dbUrl": "...", "passportPrivateKey": "...", "mailPassword": "..."}
 *
 * start.sh runs it on every start and evals its output, which is four shell
 * assignments (APP_KEY, DB_URL, PASSPORT_PRIVATE_KEY, MAIL_PASSWORD), each
 * value in single quotes so no character in it can run as shell code.
 *
 * Exits 1, printing nothing on stdout, if the setting is missing, is not a
 * JSON object, has an unknown key, or a key is missing, empty or not text.
 * Error lines name the key, never a value, and never the name of an unknown
 * key (a value pasted in the wrong place could end up as a key).
 */

declare(strict_types=1);

// Warnings must never reach stdout: start.sh evals stdout.
ini_set('display_errors', 'stderr');

const PPI_KEYS = [
    'appKey' => 'APP_KEY',
    'dbUrl' => 'DB_URL',
    'passportPrivateKey' => 'PASSPORT_PRIVATE_KEY',
    'mailPassword' => 'MAIL_PASSWORD',
];

function ppi_fail(string $message): never
{
    fwrite(STDERR, "ppi-config: {$message}\n");
    exit(1);
}

$raw = getenv('TWOFAUTH_CONFIG');
if (!is_string($raw) || trim($raw) === '') {
    ppi_fail('TWOFAUTH_CONFIG is missing or empty');
}

try {
    // Objects stay objects, so a JSON list is refused below.
    $config = json_decode($raw, false, 4, JSON_THROW_ON_ERROR);
} catch (JsonException) {
    // The exception text adds nothing useful and is not printed.
    ppi_fail('TWOFAUTH_CONFIG is not valid JSON');
}
if (!$config instanceof stdClass) {
    ppi_fail('TWOFAUTH_CONFIG must be a JSON object with the keys ' . implode(', ', array_keys(PPI_KEYS)));
}

$values = get_object_vars($config);
$unknown = array_diff(array_map('strval', array_keys($values)), array_keys(PPI_KEYS));
if ($unknown !== []) {
    ppi_fail(count($unknown) . ' unknown key(s) in TWOFAUTH_CONFIG; allowed: ' . implode(', ', array_keys(PPI_KEYS)));
}

$lines = [];
foreach (PPI_KEYS as $key => $name) {
    if (!array_key_exists($key, $values)) {
        ppi_fail("TWOFAUTH_CONFIG key {$key} is missing");
    }
    $value = $values[$key];
    if (!is_string($value)) {
        ppi_fail("TWOFAUTH_CONFIG key {$key} must be text");
    }
    if (trim($value) === '') {
        ppi_fail("TWOFAUTH_CONFIG key {$key} is empty");
    }
    if (str_contains($value, "\0")) {
        ppi_fail("TWOFAUTH_CONFIG key {$key} contains a NUL character");
    }
    // POSIX single quotes keep every character as it is; a single quote in
    // the value is written as '"'"' (close, quoted quote, reopen).
    $lines[] = $name . "='" . str_replace("'", "'\"'\"'", $value) . "'";
}

echo implode("\n", $lines), "\n";
