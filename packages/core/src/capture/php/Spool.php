<?php

// Spool lines (capture and snapshot design §4.3, WP 13.20c): one per request, "\x1e" + JSON + "\n", appended to
// <SUITE_CAPTURE_DIR>/<pid>.ndjson under LOCK_EX, the file opened and closed for each line, so each PHP worker process
// has its own file and the core can move one aside between lines. JSON escapes every control character, so a line
// holds no other separator or newline. A line stays under the core's 4 MiB cap: past it the record sheds queries past
// the first 200, then mail bodies, then logs, then everything but its summary, each marked truncated. The folder and
// its files are the user's alone.

namespace SuiteCapture;

final class Spool
{
    /** The core cuts a longer line (§4.3); this leaves room for the separator and the newline. */
    public const LINE_BYTES = 4 * 1024 * 1024 - 2;

    private const JSON = \JSON_UNESCAPED_SLASHES | \JSON_UNESCAPED_UNICODE | \JSON_INVALID_UTF8_SUBSTITUTE | \JSON_PARTIAL_OUTPUT_ON_ERROR | \JSON_PRESERVE_ZERO_FRACTION;

    public static function append(string $dir, array $record): void
    {
        $json = self::encode($record);
        if ($json === null) {
            return;
        }
        $mask = \umask(0077);
        try {
            if (!\is_dir($dir) && !@\mkdir($dir, 0700, true) && !\is_dir($dir)) {
                return;
            }
            $handle = @\fopen($dir . \DIRECTORY_SEPARATOR . \getmypid() . '.ndjson', 'ab');
            if ($handle === false) {
                return;
            }
            try {
                if (\flock($handle, \LOCK_EX)) {
                    \fwrite($handle, "\x1e" . $json . "\n");
                    \fflush($handle);
                    \flock($handle, \LOCK_UN);
                }
            } finally {
                \fclose($handle);
            }
        } finally {
            \umask($mask);
        }
    }

    /** The record as one line's JSON, shed until it fits; null when even its summary doesn't. */
    public static function encode(array $record): ?string
    {
        foreach (self::shed($record) as $candidate) {
            $json = \json_encode($candidate, self::JSON);
            if (\is_string($json) && \strlen($json) <= self::LINE_BYTES) {
                return $json;
            }
        }
        return null;
    }

    /** The record, then lighter versions of it, in the order the cap gives them up. */
    private static function shed(array $record): \Generator
    {
        yield $record;
        if (\count($record['queries']) > 200) {
            $record['queries'] = \array_slice($record['queries'], 0, 200);
            $record['truncated']['queries'] = true;
            yield $record;
        }
        foreach ($record['mail'] as $index => $mail) {
            $record['mail'][$index]['text'] = null;
            $record['mail'][$index]['html'] = null;
        }
        $record['truncated']['mail'] = $record['truncated']['mail'] || $record['mail'] !== [];
        yield $record;
        $record['logs'] = [];
        $record['truncated']['logs'] = true;
        yield $record;
        foreach (['queries', 'exceptions', 'mail', 'jobs'] as $part) {
            $record['truncated'][$part] = $record['truncated'][$part] || $record[$part] !== [];
            $record[$part] = [];
        }
        yield $record;
    }
}
