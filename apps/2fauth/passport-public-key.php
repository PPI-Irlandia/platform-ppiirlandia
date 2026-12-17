<?php
/*
 * Prints the PEM public key that belongs to the RSA private key in
 * PASSPORT_PRIVATE_KEY. start.sh runs it on every start and exports the
 * result as PASSPORT_PUBLIC_KEY, so the public key needs no secret.
 *
 * Exits 1 if the private key is missing, not a valid RSA key, or shorter
 * than 2048 bits. It never prints the private key or OpenSSL's error text.
 */

declare(strict_types=1);

function ppi_fail(string $message): never
{
    while (openssl_error_string() !== false) {
        // Drop OpenSSL's error queue; it adds nothing useful here.
    }
    fwrite(STDERR, "ppi-passport-key: {$message}\n");
    exit(1);
}

$pem = getenv('PASSPORT_PRIVATE_KEY');
if (!is_string($pem) || $pem === '') {
    ppi_fail('PASSPORT_PRIVATE_KEY is missing');
}
// Passport turns a literal "\n" into a newline, so do the same here.
$pem = str_replace('\n', "\n", $pem);

$key = openssl_pkey_get_private($pem);
if ($key === false) {
    ppi_fail('PASSPORT_PRIVATE_KEY is not a valid private key');
}
$details = openssl_pkey_get_details($key);
if ($details === false || ($details['type'] ?? null) !== OPENSSL_KEYTYPE_RSA) {
    ppi_fail('PASSPORT_PRIVATE_KEY must be an RSA key');
}
if (($details['bits'] ?? 0) < 2048) {
    ppi_fail('PASSPORT_PRIVATE_KEY must be at least 2048 bits');
}

echo $details['key'];
