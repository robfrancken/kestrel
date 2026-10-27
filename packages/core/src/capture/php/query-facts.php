<?php

// The query facts both of {brand}'s PHP recorders report (query-lens design §3.2; capture and snapshot design §15, WP
// 13.20c): where a query came from, the innermost application frame, and its bindings as the database got them. The
// code loader evaluates this file just before its own; the capture hook requires it from <dataDir>/capture/php/. One
// file, no dependencies, PHP 8.1+. Neither recorder's state lives here: each passes its roots, its own hidden files and
// its string cap.

namespace SuiteFacts;

final class Text
{
    /** $value cut to at most $max bytes, never inside a UTF-8 sequence. */
    public static function cut(string $value, int $max): string
    {
        if (\strlen($value) <= $max) {
            return $value;
        }
        $end = $max;
        while ($end > 0 && (\ord($value[$end]) & 0xC0) === 0x80) {
            $end--;
        }
        return \substr($value, 0, $end);
    }
}

/** Where a query came from (query-lens design §3.2): the innermost application frame, and the scratchpad line. */
final class Frames
{
    /**
     * @param list<array<string, mixed>> $frames debug_backtrace() frames, innermost first
     * @param list<string> $roots the app's root and its real path: an origin is relative to the first it's inside
     * @param \Closure(string): bool $hidden files that are never an origin: the recorder's own
     * @param string|null $userFile the scratchpad's file (a code run); its first frame's line is the second result
     * @param (\Closure(string): string)|null $mapUser what an origin in the scratchpad names its file
     * @return array{0: array{file: string, line: int}|null, 1: int|null} the origin and the scratchpad line
     */
    public static function origin(
        array $frames,
        array $roots,
        \Closure $hidden,
        ?string $userFile = null,
        ?\Closure $mapUser = null,
    ): array {
        $origin = null;
        $scratchpadLine = null;
        foreach ($frames as $frame) {
            $file = $frame['file'] ?? null;
            $line = $frame['line'] ?? 0;
            if (!\is_string($file) || !\is_int($line) || $line < 1 || $hidden($file)) {
                continue;
            }
            $scratchpad = $userFile !== null && $file === $userFile;
            if ($scratchpad) {
                $scratchpadLine ??= $line;
            }
            if ($origin === null && !self::vendor($file)) {
                $named = $scratchpad && $mapUser !== null ? $mapUser($file) : self::relative($file, $roots);
                $origin = ['file' => $named, 'line' => $line];
            }
            if ($origin !== null && ($userFile === null || $scratchpadLine !== null)) {
                break;
            }
        }
        return [$origin, $scratchpadLine];
    }

    /** Whether a frame's file is a dependency's: under a vendor/ folder. */
    public static function vendor(?string $file): bool
    {
        return $file !== null && \str_contains(\str_replace('\\', '/', $file), '/vendor/');
    }

    /** $file relative to the first root it is inside, with / separators; any other path unchanged. Drive letters
     *  compare case-insensitively. */
    public static function relative(string $file, array $roots): string
    {
        $path = \str_replace('\\', '/', $file);
        foreach ($roots as $root) {
            $root = \rtrim(\str_replace('\\', '/', (string) $root), '/') . '/';
            if ($root !== '/' && self::inside($path, $root)) {
                return \substr($path, \strlen($root));
            }
        }
        return $file;
    }

    private static function inside(string $path, string $root): bool
    {
        $drive = '/^[A-Za-z]:/';
        if (\preg_match($drive, $root) === 1 && \preg_match($drive, $path) === 1) {
            return \strcasecmp($path[0], $root[0]) === 0 && \str_starts_with(\substr($path, 1), \substr($root, 1));
        }
        return \str_starts_with($path, $root);
    }
}

/** Bindings as PDO received them (query-lens design §3.2): through the connection's prepareBindings(), then encoded
 *  for JSON. `altered` says a value isn't exactly what the database got. */
final class Bindings
{
    /** The largest integer a JSON number carries exactly: 2^53 - 1. */
    private const EXACT_INT = 9007199254740991;

    /** @return array{0: list<string|int|float|bool|null>, 1: bool} the values and whether any was altered */
    public static function encode(?object $connection, array $bindings, int $stringBytes): array
    {
        if ($connection !== null) {
            try {
                $bindings = $connection->prepareBindings($bindings);
            } catch (\Throwable) {
                // Encode them as they are.
            }
        }
        $altered = false;
        $values = [];
        foreach ($bindings as $value) {
            $values[] = self::value($value, $stringBytes, $altered);
        }
        return [$values, $altered];
    }

    private static function value(mixed $value, int $stringBytes, bool &$altered): string|int|float|bool|null
    {
        $value = match (true) {
            $value instanceof \DateTimeInterface => $value->format('Y-m-d H:i:s'),
            $value instanceof \BackedEnum => $value->value,
            $value instanceof \UnitEnum => $value->name,
            $value instanceof \Stringable => (string) $value,
            default => $value,
        };
        if (\is_string($value)) {
            $cut = Text::cut($value, $stringBytes);
            // The JSON encoder replaces invalid UTF-8 with U+FFFD.
            if ($cut !== $value || \preg_match('//u', $cut) !== 1) {
                $altered = true;
            }
            return $cut;
        }
        if (\is_int($value) && ($value > self::EXACT_INT || $value < -self::EXACT_INT)) {
            // A JSON number would lose digits: decimal text keeps them.
            $altered = true;
            return (string) $value;
        }
        if (\is_float($value) && !\is_finite($value)) {
            $altered = true;
            return (string) $value;
        }
        if ($value === null || \is_bool($value) || \is_int($value) || \is_float($value)) {
            return $value;
        }
        $altered = true;
        return \get_debug_type($value);
    }
}
