<?php

// The app record of one request (capture and snapshot design §3.2, WP 13.20c): what the provider's listeners saw, each
// part under its cap, written as one spool line when the request ends (Spool). The hook records; it never redacts (the
// core does, before anything is stored, §5.1), never reads a body, and never changes what it records: every listener
// swallows its own failures, so the app's queries, logs, mail, jobs and exception reporting run exactly as they would
// without it. Laravel that never boots (a static file, a crash before the provider) writes nothing. The record keeps a
// running count of its JSON bytes and stops keeping items once it would pass the spool's line cap, so a request with
// many large queries never holds more than one line's worth in memory (review of #359).

namespace SuiteCapture;

use SuiteFacts\Bindings;
use SuiteFacts\Frames;
use SuiteFacts\Text;

final class Recorder
{
    /** §3.2's caps, as the contract's CAPTURE_* constants. */
    private const QUERIES = 1000;
    private const SQL_BYTES = 65536;
    private const BINDINGS = 1000;
    private const BINDING_BYTES = 10240;
    private const LOGS = 500;
    private const TEXT_BYTES = 4096;
    private const EXCEPTIONS = 20;
    private const TRACE = 50;
    private const MAIL = 50;
    private const ADDRESSES = 50;
    private const MAIL_BODY_BYTES = 65536;
    private const JOBS = 100;
    private const PATH_BYTES = 2048;
    private const LEVELS = ['emergency', 'alert', 'critical', 'error', 'warning', 'notice', 'info', 'debug'];
    private const ROUTER_ID = '/^r_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$/D';
    /** What the items may take, leaving the line room for the record's summary. */
    private const ITEM_BYTES = Spool::LINE_BYTES - 65536;

    private static ?string $spool = null;
    /** @var list<string> the app's folder and its real path */
    private static array $roots = [];
    private static float $started = 0.0;
    private static bool $booted = false;
    private static bool $written = false;
    /** The JSON bytes of the items kept so far. */
    private static int $bytes = 0;
    /** @var array<string, mixed> */
    private static array $record = [];

    public static function start(string $base, string $spool, bool $shared): void
    {
        self::$spool = $spool;
        self::$roots = \array_values(\array_unique([$base, (string) (\realpath($base) ?: $base)]));
        self::$started = \microtime(true);
        $path = \parse_url((string) ($_SERVER['REQUEST_URI'] ?? '/'), \PHP_URL_PATH);
        self::$record = [
            'v' => 1,
            'requestId' => self::requestId(),
            'shared' => $shared,
            'method' => self::cut(\strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET')), 16) ?: 'GET',
            'path' => self::cut(\is_string($path) && $path !== '' ? $path : '/', self::PATH_BYTES),
            'startedAt' => self::at(self::$started),
            'ms' => 0,
            'memoryPeakBytes' => 0,
            'status' => null,
            'route' => null,
            'queries' => [],
            'logs' => [],
            'exceptions' => [],
            'mail' => [],
            'jobs' => [],
            'truncated' => ['queries' => false, 'logs' => false, 'exceptions' => false, 'mail' => false, 'jobs' => false],
        ];
        \register_shutdown_function([self::class, 'finish']);
    }

    public static function started(): bool
    {
        return self::$spool !== null;
    }

    /** The provider booted: Laravel is handling this request, so it gets a record. */
    public static function booted(): void
    {
        self::$booted = self::started();
    }

    /** The router's X-Request-Id when it is one (§3.3), else `a_` and a UUIDv7 of the hook's own. */
    private static function requestId(): string
    {
        $header = $_SERVER['HTTP_X_REQUEST_ID'] ?? '';
        if (\is_string($header) && \preg_match(self::ROUTER_ID, $header) === 1) {
            return $header;
        }
        $random = \bin2hex(\random_bytes(10));
        $variant = \dechex(8 | (\hexdec($random[3]) & 3));
        return 'a_' . \sprintf('%012x', (int) \floor(\microtime(true) * 1000)) . '7' . \substr($random, 0, 3) . $variant . \substr($random, 4, 15);
    }

    /** The QueryExecuted listener. */
    public static function query(object $event): void
    {
        if (!self::$booted) {
            return;
        }
        try {
            if (self::full('queries', self::QUERIES)) {
                return;
            }
            $connection = isset($event->connection) && \is_object($event->connection) ? $event->connection : null;
            $sql = (string) ($event->sql ?? '');
            $kept = self::cut($sql, self::SQL_BYTES);
            $raw = \array_values((array) ($event->bindings ?? []));
            $cut = $kept !== $sql || \count($raw) > self::BINDINGS;
            [$bindings, $altered] = Bindings::encode($connection, \array_slice($raw, 0, self::BINDINGS), self::BINDING_BYTES);
            [$origin] = Frames::origin(\debug_backtrace(\DEBUG_BACKTRACE_IGNORE_ARGS), self::$roots, self::hidden(...));
            self::keep('queries', [
                'sql' => $kept,
                'bindings' => $bindings,
                'timeMs' => \max(0.0, (float) ($event->time ?? 0)),
                'connection' => self::cut((string) ($event->connectionName ?? ''), 256),
                'origin' => $origin === null ? null : ['file' => self::cut($origin['file'], 4096), 'line' => $origin['line']],
                ...self::facts($connection),
                'rows' => null,
                'altered' => $cut || $altered,
            ]);
        } catch (\Throwable) {
            // Recording never fails the query.
        }
    }

    /** A connection's driver and database name (a file path for SQLite), never its host, user or password. */
    private static function facts(?object $connection): array
    {
        if ($connection === null) {
            return [];
        }
        try {
            $database = $connection->getDatabaseName();
            return [
                'driver' => self::cut((string) $connection->getDriverName(), 64),
                'database' => \is_string($database) && $database !== '' ? self::cut($database, 256) : null,
            ];
        } catch (\Throwable) {
            return [];
        }
    }

    /** The MessageLogged listener. */
    public static function log(object $event): void
    {
        if (!self::$booted) {
            return;
        }
        try {
            if (self::full('logs', self::LOGS)) {
                return;
            }
            $level = \strtolower((string) ($event->level ?? ''));
            $message = $event->message ?? '';
            $context = \is_array($event->context ?? null) ? $event->context : [];
            self::keep('logs', [
                'level' => \in_array($level, self::LEVELS, true) ? $level : 'debug',
                'message' => self::cut(\is_string($message) || $message instanceof \Stringable ? (string) $message : self::json($message), self::TEXT_BYTES),
                'context' => $context === [] ? null : self::cut(self::json($context), self::TEXT_BYTES),
                'channel' => null,
                'at' => self::at(\microtime(true)),
            ]);
        } catch (\Throwable) {
            // Recording never fails the log call.
        }
    }

    /** The exception handler's reportable callback: records, and returns nothing, so reporting goes on unchanged. */
    public static function exception(\Throwable $e): void
    {
        if (!self::$booted) {
            return;
        }
        try {
            if (self::full('exceptions', self::EXCEPTIONS)) {
                return;
            }
            self::keep('exceptions', [
                'class' => self::cut(\get_class($e), 512),
                'message' => self::cut($e->getMessage(), self::TEXT_BYTES),
                'file' => self::cut(Frames::relative($e->getFile(), self::$roots), 4096),
                'line' => $e->getLine(),
                'trace' => self::trace($e->getTrace()),
            ]);
        } catch (\Throwable) {
            // Recording never changes what the handler decides.
        }
    }

    /**
     * The stack as the code loader reports it (file, line, call, vendor), the hook's own frames left out, at most
     * self::TRACE frames: the app's first, then the vendor's, each kept in its place in the stack.
     */
    private static function trace(array $frames): array
    {
        $all = [];
        foreach ($frames as $frame) {
            $file = isset($frame['file']) && \is_string($frame['file']) ? $frame['file'] : null;
            if ($file !== null && self::hidden($file)) {
                continue;
            }
            $all[] = [
                'file' => $file === null ? null : self::cut(Frames::relative($file, self::$roots), 4096),
                'line' => isset($frame['line']) && \is_int($frame['line']) ? $frame['line'] : null,
                'call' => self::cut(($frame['class'] ?? '') . ($frame['type'] ?? '') . ($frame['function'] ?? ''), 512),
                'vendor' => Frames::vendor($file),
            ];
        }
        if (\count($all) <= self::TRACE) {
            return $all;
        }
        $keep = [];
        foreach ([false, true] as $vendor) {
            foreach ($all as $index => $frame) {
                if ($frame['vendor'] === $vendor && \count($keep) < self::TRACE) {
                    $keep[$index] = $frame;
                }
            }
        }
        \ksort($keep);
        return \array_values($keep);
    }

    /** The MessageSent listener: the sent message's addresses, bodies and attachments' names, types and sizes. */
    public static function mail(object $event): void
    {
        if (!self::$booted) {
            return;
        }
        try {
            if (self::full('mail', self::MAIL)) {
                return;
            }
            $message = $event->message ?? null;
            if (!\is_object($message)) {
                return;
            }
            $call = static fn (string $method): mixed => \method_exists($message, $method) ? $message->{$method}() : null;
            $subject = $call('getSubject');
            $data = \is_array($event->data ?? null) ? $event->data : [];
            $attachments = [];
            foreach (\array_slice(\is_array($parts = $call('getAttachments')) ? $parts : [], 0, self::ADDRESSES) as $part) {
                $body = \method_exists($part, 'getBody') ? $part->getBody() : null;
                $type = \method_exists($part, 'getMediaType') ? $part->getMediaType() . '/' . $part->getMediaSubtype() : 'application/octet-stream';
                $attachments[] = [
                    'name' => self::cut((string) (\method_exists($part, 'getFilename') ? $part->getFilename() : '') ?: 'attachment', 256),
                    'type' => self::cut($type, 256),
                    'size' => \is_string($body) ? \strlen($body) : 0,
                ];
            }
            self::keep('mail', [
                'mailer' => self::cut(\is_string($data['mailer'] ?? null) ? $data['mailer'] : 'default', 64),
                'subject' => \is_string($subject) ? self::cut($subject, 998) : null,
                'from' => self::addresses($call('getFrom')),
                'to' => self::addresses($call('getTo')),
                'cc' => self::addresses($call('getCc')),
                'bcc' => self::addresses($call('getBcc')),
                'text' => \is_string($text = $call('getTextBody')) ? self::cut($text, self::MAIL_BODY_BYTES) : null,
                'html' => \is_string($html = $call('getHtmlBody')) ? self::cut($html, self::MAIL_BODY_BYTES) : null,
                'attachments' => $attachments,
            ]);
        } catch (\Throwable) {
            // Recording never fails the send.
        }
    }

    private static function addresses(mixed $list): array
    {
        $kept = [];
        foreach (\array_slice(\is_array($list) ? $list : [], 0, self::ADDRESSES) as $address) {
            $text = \is_object($address) && \method_exists($address, 'toString') ? $address->toString() : (\is_string($address) ? $address : '');
            $kept[] = self::cut($text, 320);
        }
        return $kept;
    }

    /** The JobQueued listener: the job's class and where it goes, never its payload (only its size). */
    public static function job(object $event): void
    {
        if (!self::$booted) {
            return;
        }
        try {
            if (self::full('jobs', self::JOBS)) {
                return;
            }
            $job = $event->job ?? null;
            $class = \is_object($job) ? \get_class($job) : (\is_string($job) && $job !== '' ? $job : \get_debug_type($job));
            // Laravel 10's JobQueued has no queue or delay.
            $queue = isset($event->queue) && \is_string($event->queue) ? $event->queue : null;
            $connection = isset($event->connectionName) && \is_string($event->connectionName) ? $event->connectionName : null;
            $payload = $event->payload ?? null;
            self::keep('jobs', [
                'job' => self::cut($class, 512),
                'queue' => $queue === null ? null : self::cut($queue, 256),
                'connection' => $connection === null ? null : self::cut($connection, 256),
                'delay' => self::seconds($event->delay ?? null),
                'payloadBytes' => \is_string($payload) ? \strlen($payload) : null,
                'at' => self::at(\microtime(true)),
            ]);
        } catch (\Throwable) {
            // Recording never fails the dispatch.
        }
    }

    /** A queue delay in seconds: a number of them, a time, or an interval; null for none. */
    private static function seconds(mixed $delay): int|float|null
    {
        if (\is_int($delay) || \is_float($delay)) {
            return \max(0, $delay);
        }
        if ($delay instanceof \DateTimeInterface) {
            return \max(0, $delay->getTimestamp() - \time());
        }
        if ($delay instanceof \DateInterval) {
            return \max(0, (new \DateTimeImmutable())->add($delay)->getTimestamp() - \time());
        }
        return null;
    }

    /** The RequestHandled listener: the matched route and the status Laravel sent. */
    public static function handled(object $event): void
    {
        if (!self::$booted) {
            return;
        }
        try {
            $request = $event->request ?? null;
            $response = $event->response ?? null;
            $route = \is_object($request) && \method_exists($request, 'route') ? $request->route() : null;
            if (\is_object($route) && \method_exists($route, 'uri')) {
                $name = \method_exists($route, 'getName') ? $route->getName() : null;
                self::$record['route'] = [
                    'name' => \is_string($name) ? self::cut($name, 256) : null,
                    'uri' => self::cut('/' . \ltrim((string) $route->uri(), '/'), self::PATH_BYTES),
                ];
            }
            if (\is_object($response) && \method_exists($response, 'getStatusCode')) {
                self::$record['status'] = (int) $response->getStatusCode();
            }
        } catch (\Throwable) {
            // Recording never changes the response.
        }
    }

    /** Writes the record once, when the request ends: the app's terminating callback, or else at shutdown. */
    public static function finish(): void
    {
        if (!self::$booted || self::$written || self::$spool === null) {
            return;
        }
        self::$written = true;
        try {
            self::$record['ms'] = \max(0.0, \round((\microtime(true) - self::$started) * 1000, 3));
            self::$record['memoryPeakBytes'] = \memory_get_peak_usage(true);
            if (self::$record['status'] === null && \is_int($code = \http_response_code()) && $code >= 100) {
                self::$record['status'] = $code;
            }
            Spool::append(self::$spool, self::$record);
        } catch (\Throwable) {
            // A record lost is better than a request broken.
        }
    }

    /** The hook's own files: never an origin, never in a trace. */
    private static function hidden(string $file): bool
    {
        return \str_starts_with(\str_replace('\\', '/', $file), \str_replace('\\', '/', __DIR__) . '/');
    }

    /**
     * `$text` as valid UTF-8 (each invalid sequence replaced by U+FFFD first, as JSON would) cut to `$bytes`: replaced
     * after the cut, three bytes for each bad one would pass the contract's caps (review of #359).
     */
    private static function cut(string $text, int $bytes): string
    {
        if (\preg_match('//u', $text) !== 1) {
            $text = \htmlspecialchars_decode(\htmlspecialchars($text, \ENT_SUBSTITUTE | \ENT_NOQUOTES, 'UTF-8'), \ENT_NOQUOTES);
        }
        return Text::cut($text, $bytes);
    }

    /** Whether a part takes no more items: it holds its cap, or the record its bytes. Marks it truncated if so. */
    private static function full(string $part, int $cap): bool
    {
        if (\count(self::$record[$part]) < $cap && self::$bytes < self::ITEM_BYTES) {
            return false;
        }
        self::$record['truncated'][$part] = true;
        return true;
    }

    /** Keeps an item while the record stays within its bytes; past them, marks the part truncated instead. */
    private static function keep(string $part, array $item): void
    {
        $json = \json_encode($item, Spool::JSON);
        if (!\is_string($json) || self::$bytes + \strlen($json) + 1 > self::ITEM_BYTES) {
            self::$record['truncated'][$part] = true;
            return;
        }
        self::$bytes += \strlen($json) + 1;
        self::$record[$part][] = $item;
    }

    /** UTC, to the millisecond. */
    private static function at(float $time): string
    {
        return \gmdate('Y-m-d\TH:i:s', (int) $time) . \sprintf('.%03dZ', (int) (($time - \floor($time)) * 1000));
    }

    /** A value as JSON text, objects named by their class (an exception by its class and message), 4 levels deep. */
    private static function json(mixed $value): string
    {
        $text = \json_encode(self::plain($value, 0), Spool::JSON);
        return \is_string($text) ? $text : 'null';
    }

    private static function plain(mixed $value, int $depth): mixed
    {
        if ($value === null || \is_scalar($value)) {
            return \is_string($value) ? self::cut($value, self::TEXT_BYTES) : $value;
        }
        if ($value instanceof \Throwable) {
            return ['exception' => \get_class($value), 'message' => self::cut($value->getMessage(), self::TEXT_BYTES)];
        }
        if ($value instanceof \DateTimeInterface) {
            return $value->format(\DATE_ATOM);
        }
        if (\is_object($value)) {
            return \get_class($value);
        }
        if (!\is_array($value) || $depth >= 4) {
            return \get_debug_type($value);
        }
        $plain = [];
        foreach (\array_slice($value, 0, 50, true) as $key => $item) {
            $plain[$key] = self::plain($item, $depth + 1);
        }
        return $plain;
    }
}
