<?php

// The PHP migration previews' shared start (deploy applet design §3.5): the stage writes it, then one preview helper
// (pretend.php for Laravel, doctrine.php for a Symfony app's Doctrine Migrations), as one script piped to `php` in the
// new release. It reads the run's marker (argv[1]) and the longest event line the core reads whole (argv[2]), and gives
// the helper $emit, which prints its one `migrations` event, $failed, and $binding, a binding as JSON can carry it.

declare(strict_types=1);

$marker = $argv[1] ?? '';
// The longest event line the core reads whole (DEPLOY_EVENT_LINE_MAX_BYTES): a longer preview would arrive as output
// and be lost, so it is reported as an error instead, which the plan treats as no preview.
$maxBytes = max(1024, (int) ($argv[2] ?? 4 * 1024 * 1024));

$emit = static function (array $event) use ($marker, $maxBytes): void {
    $flags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR;
    $line = "\x1e" . $marker . "\x1f" . json_encode(['type' => 'migrations'] + $event, $flags) . "\n";
    if (strlen($line) > $maxBytes) {
        $tooLarge = [
            'type' => 'migrations',
            'driver' => $event['driver'] ?? null,
            'pending' => [],
            'tableMissing' => $event['tableMissing'] ?? false,
            'error' => sprintf('The migration preview is larger than %d KiB, so it is not shown.', intdiv($maxBytes, 1024)),
        ];
        $line = "\x1e" . $marker . "\x1f" . json_encode($tooLarge, $flags) . "\n";
    }
    fwrite(STDOUT, $line);
};

$failed = static function (string $message) use ($emit): void {
    $emit(['driver' => null, 'pending' => [], 'tableMissing' => false, 'error' => $message]);
};

/** A binding as JSON can carry it: scalars and null as they are, dates as text, anything else as its string form. */
$binding = static function (mixed $value): string|int|float|bool|null {
    if ($value === null || is_scalar($value)) {
        return $value;
    }
    if ($value instanceof DateTimeInterface) {
        return $value->format('Y-m-d H:i:s');
    }
    if ($value instanceof BackedEnum) {
        return $value->value;
    }
    return $value instanceof Stringable ? (string) $value : get_debug_type($value);
};

if (PHP_VERSION_ID < 80100) {
    $failed('The migration preview needs PHP 8.1 or newer.');
    exit(0);
}
