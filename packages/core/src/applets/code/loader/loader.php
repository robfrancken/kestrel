<?php

// Run-code design §3.2 (with the §10 amendments): the loader every code run evaluates before calling
// \SuiteCode\run($code, $options). One file, no dependencies, PHP 8.1+. It bootstraps the project (Composer, then
// Laravel when there is one), captures queries, dumps and echoed output, optionally wraps the run in database
// transactions that are rolled back, evaluates the code and encodes its value with a bounded encoder. Everything it
// reports is a framed line on STDOUT: "\x1e<marker>\x1f<JSON>\n" (§3.4), written past the output buffer.

namespace SuiteCode;

/** Writes framed events. The marker lives only here. */
final class Channel
{
    private static string $marker = '';

    public static function open(string $marker): void
    {
        if (self::$marker === '') {
            self::$marker = $marker;
        }
    }

    public static function emit(array $event): void
    {
        $json = \json_encode($event, \JSON_INVALID_UTF8_SUBSTITUTE | \JSON_PRESERVE_ZERO_FRACTION);
        if ($json === false) {
            return;
        }
        \fwrite(\STDOUT, "\x1e" . self::$marker . "\x1f" . $json . "\n");
        \fflush(\STDOUT);
    }

    public static function status(string $code, ?string $detail = null): void
    {
        self::emit($detail === null ? ['type' => 'status', 'code' => $code] : ['type' => 'status', 'code' => $code, 'detail' => $detail]);
    }
}

/** The run's state and the hooks that report what happens during it. */
final class Run
{
    /** 'boot' while bootstrapping, 'run' once the code may run, 'stopped' after a pre-run failure. */
    public static string $phase = 'boot';
    public static array $limits = [];
    public static string $name = '';
    /** The file name PHP gives the scratchpad's eval'd code. */
    public static string $userFile = '';
    public static string $loaderFile = '';
    public static string $scriptFile = '';
    /** The run's root and its real path, for origins behind a `current` symlink (query-lens design §3.2). */
    public static array $roots = [];
    /** Laravel's database manager, when the app has one. */
    public static ?object $db = null;
    /** @var array<int, object> connections with a rollback transaction, by spl_object_id */
    private static array $protected = [];
    private static int $queries = 0;
    private static bool $queriesTruncated = false;

    public static function mapFile(?string $file): ?string
    {
        if ($file === null || $file === '') {
            return null;
        }
        return $file === self::$userFile ? 'code://' . self::$name : $file;
    }

    public static function hiddenFile(?string $file): bool
    {
        return $file !== null && ($file === self::$loaderFile || $file === self::$scriptFile);
    }

    public static function dump(mixed $value): void
    {
        Channel::emit(['type' => 'dump', 'node' => (new Encoder(self::$limits))->encode($value)]);
    }

    /** The QueryExecuted listener: reports the statement while the run is under limits.queries. */
    public static function query(object $event): void
    {
        $connection = $event->connection;
        if (self::$queries >= self::$limits['queries']) {
            if (!self::$queriesTruncated) {
                self::$queriesTruncated = true;
                Channel::status('truncated', 'queries');
            }
            return;
        }
        self::$queries++;
        [$bindings, $altered] = Bindings::encode($connection, (array) $event->bindings);
        [$origin, $scratchpadLine] = Frames::origin(\debug_backtrace(\DEBUG_BACKTRACE_IGNORE_ARGS));
        Channel::emit([
            'type' => 'query',
            'sql' => (string) $event->sql,
            'bindings' => $bindings,
            'timeMs' => \max(0.0, (float) $event->time),
            'connection' => (string) $event->connectionName,
            'origin' => $origin,
            'scratchpadLine' => $scratchpadLine,
            ...self::facts($connection),
            'rows' => null,
            'altered' => $altered,
        ]);
    }

    /** A connection's driver and database name (a file path for SQLite), never its host, user or password. */
    private static function facts(object $connection): array
    {
        try {
            $database = $connection->getDatabaseName();
            return [
                'driver' => (string) $connection->getDriverName(),
                'database' => \is_string($database) && $database !== '' ? $database : null,
            ];
        } catch (\Throwable) {
            return [];
        }
    }

    /** The statement of the first QueryException in $e's chain (hand-off #2), or null. */
    private static function failedQuery(\Throwable $e): ?array
    {
        for ($x = $e; $x !== null; $x = $x->getPrevious()) {
            if (!$x instanceof \Illuminate\Database\QueryException) {
                continue;
            }
            $name = \method_exists($x, 'getConnectionName') ? (string) $x->getConnectionName() : '';
            try {
                // Only a connection the run already resolved: looking one up could connect.
                $connection = self::$db?->getConnections()[$name] ?? null;
            } catch (\Throwable) {
                $connection = null;
            }
            [$bindings, $altered] = Bindings::encode($connection, $x->getBindings());
            return ['sql' => $x->getSql(), 'bindings' => $bindings, 'connection' => $name]
                + ($connection === null ? [] : self::facts($connection))
                + ['altered' => $altered];
        }
        return null;
    }

    /** Starts the rollback transaction on a database connection (once per connection object and connect). */
    public static function protect(object $connection): void
    {
        self::$protected[\spl_object_id($connection)] = $connection;
        if ($connection->transactionLevel() > 0) {
            return;
        }
        try {
            $connection->beginTransaction();
        } catch (\Throwable $e) {
            // Never let the code write outside the transaction: the connection stays unusable for this run.
            $fail = static fn () => throw new \RuntimeException('Could not start the rollback transaction: ' . $e->getMessage(), 0, $e);
            $connection->setPdo($fail)->setReadPdo($fail);
            throw $e;
        }
    }

    /** Rolls back every protected connection; true when one had a transaction to roll back. */
    public static function rollBackAll(): bool
    {
        $did = false;
        foreach (self::$protected as $connection) {
            try {
                if ($connection->transactionLevel() > 0) {
                    $connection->rollBack(0);
                    $did = true;
                }
            } catch (\Throwable) {
                // A connection that failed mid-run has nothing left to keep: the database drops an open
                // transaction with the connection.
            }
        }
        return $did;
    }

    public static function shutdown(): void
    {
        if (self::$phase === 'boot') {
            $error = self::fatalError();
            Channel::status('bootFailed', $error ?? 'The app stopped while booting');
            return;
        }
        if (self::$phase === 'run') {
            // Shutdown functions the code registered run first, so their writes are rolled back too.
            \register_shutdown_function([self::class, 'finish']);
        }
    }

    public static function finish(): void
    {
        self::$phase = 'done';
        while (\ob_get_level() > 0) {
            if (!@\ob_end_flush()) {
                break;
            }
        }
        if (self::rollBackAll()) {
            Channel::status('rolledBack');
        }
        // A fatal error (a timeout, memory) is not a normal end: no 'complete', the run finishes 'failed'.
        if (self::fatalError() === null) {
            Channel::status('complete');
        }
    }

    private static function fatalError(): ?string
    {
        $error = \error_get_last();
        $fatal = [\E_ERROR, \E_PARSE, \E_CORE_ERROR, \E_COMPILE_ERROR, \E_USER_ERROR];
        return $error !== null && \in_array($error['type'], $fatal, true) ? (string) $error['message'] : null;
    }

    public static function exception(\Throwable $e): array
    {
        $trace = [];
        foreach ($e->getTrace() as $frame) {
            $file = $frame['file'] ?? null;
            if (self::hiddenFile($file)) {
                continue;
            }
            if (\count($trace) >= 200) {
                break;
            }
            $trace[] = [
                'file' => self::mapFile($file),
                'line' => $frame['line'] ?? null,
                // PHP 8.4 names closures after their file: '{closure:<file>:<line>}'.
                'call' => \str_replace(self::$userFile, 'code://' . self::$name, ($frame['class'] ?? '') . ($frame['type'] ?? '') . $frame['function']),
                'vendor' => $file !== null && \str_contains(\str_replace('\\', '/', $file), '/vendor/'),
            ];
        }
        $previous = [];
        for ($p = $e->getPrevious(); $p !== null && \count($previous) < 20; $p = $p->getPrevious()) {
            $previous[] = ['class' => \get_class($p), 'message' => $p->getMessage(), 'file' => self::mapFile($p->getFile()), 'line' => $p->getLine()];
        }
        $query = self::failedQuery($e);
        return [
            'type' => 'exception',
            'class' => \get_class($e),
            'message' => $e->getMessage(),
            'code' => (string) $e->getCode(),
            'file' => self::mapFile($e->getFile()),
            'line' => $e->getLine(),
            'trace' => $trace,
            'previous' => $previous,
        ] + ($query === null ? [] : ['query' => $query]);
    }
}

/** Where a query came from (query-lens design §3.2): the innermost application frame, and the scratchpad line. */
final class Frames
{
    /**
     * @param list<array<string, mixed>> $frames debug_backtrace() frames, innermost first
     * @return array{0: array{file: string, line: int}|null, 1: int|null} the origin and the scratchpad line
     */
    public static function origin(array $frames): array
    {
        $origin = null;
        $scratchpadLine = null;
        foreach ($frames as $frame) {
            $file = $frame['file'] ?? null;
            $line = $frame['line'] ?? 0;
            if (!\is_string($file) || !\is_int($line) || $line < 1 || Run::hiddenFile($file)) {
                continue;
            }
            $scratchpad = $file === Run::$userFile;
            if ($scratchpad) {
                $scratchpadLine ??= $line;
            }
            if ($origin === null && !\str_contains(\str_replace('\\', '/', $file), '/vendor/')) {
                $origin = ['file' => $scratchpad ? (string) Run::mapFile($file) : self::relative($file, Run::$roots), 'line' => $line];
            }
            if ($origin !== null && $scratchpadLine !== null) {
                break;
            }
        }
        return [$origin, $scratchpadLine];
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
    public static function encode(?object $connection, array $bindings): array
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
            $values[] = self::value($value, $altered);
        }
        return [$values, $altered];
    }

    private static function value(mixed $value, bool &$altered): string|int|float|bool|null
    {
        $value = match (true) {
            $value instanceof \DateTimeInterface => $value->format('Y-m-d H:i:s'),
            $value instanceof \BackedEnum => $value->value,
            $value instanceof \UnitEnum => $value->name,
            $value instanceof \Stringable => (string) $value,
            default => $value,
        };
        if (\is_string($value)) {
            $cut = Encoder::cut($value, (int) Run::$limits['stringBytes']);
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

/** The bounded value encoder (contracts: CodeValueNode). */
final class Encoder
{
    private int $bytes = 0;
    /** @var array<int, true> objects on the current path, for recursion */
    private array $path = [];

    public function __construct(private array $limits)
    {
    }

    /** Cuts a string to at most $max bytes without splitting a UTF-8 character. */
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

    public function encode(mixed $value, int $depth = 0): array
    {
        if ($this->bytes >= $this->limits['bytes']) {
            return ['type' => 'truncated', 'reason' => 'size', 'class' => \is_object($value) ? \get_class($value) : null];
        }
        $this->bytes += 24;
        if ($value === null) {
            return ['type' => 'null'];
        }
        if (\is_bool($value)) {
            return ['type' => 'bool', 'value' => $value];
        }
        if (\is_int($value)) {
            return ['type' => 'int', 'value' => (string) $value];
        }
        if (\is_float($value)) {
            return ['type' => 'float', 'value' => \is_nan($value) ? 'NAN' : (\is_infinite($value) ? ($value > 0 ? 'INF' : '-INF') : $value)];
        }
        if (\is_string($value)) {
            $cut = self::cut($value, (int) $this->limits['stringBytes']);
            $this->bytes += \strlen($cut);
            return ['type' => 'string', 'value' => $cut, 'length' => \strlen($value), 'truncated' => $cut !== $value];
        }
        if (\is_array($value)) {
            if ($depth >= $this->limits['depth']) {
                return ['type' => 'truncated', 'reason' => 'depth', 'class' => null];
            }
            [$items, $truncated] = $this->entries($value, $depth);
            return ['type' => 'array', 'count' => \count($value), 'list' => \array_is_list($value), 'items' => $items, 'truncated' => $truncated];
        }
        if (\is_object($value)) {
            return $this->object($value, $depth);
        }
        // Resources, open or closed.
        return ['type' => 'resource', 'kind' => \is_resource($value) ? \get_resource_type($value) : 'closed'];
    }

    private function object(object $value, int $depth): array
    {
        $class = \get_class($value);
        if ($value instanceof \Closure) {
            $reflection = new \ReflectionFunction($value);
            $file = $reflection->getFileName();
            $line = $reflection->getStartLine();
            return ['type' => 'closure', 'file' => $file === false ? null : Run::mapFile($file), 'line' => $line === false ? null : $line];
        }
        if ($value instanceof \UnitEnum) {
            return ['type' => 'enum', 'class' => $class, 'case' => $value->name, 'value' => $value instanceof \BackedEnum ? $value->value : null];
        }
        if ($value instanceof \DateTimeInterface) {
            $format = $value->format('u') === '000000' ? 'Y-m-d\TH:i:sP' : 'Y-m-d\TH:i:s.uP';
            return ['type' => 'date', 'class' => $class, 'iso' => $value->format($format), 'timezone' => $value->getTimezone()->getName()];
        }
        if ($depth >= $this->limits['depth']) {
            return ['type' => 'truncated', 'reason' => 'depth', 'class' => $class];
        }
        $id = \spl_object_id($value);
        if (isset($this->path[$id])) {
            return ['type' => 'truncated', 'reason' => 'recursion', 'class' => $class];
        }
        $this->path[$id] = true;
        try {
            if ($value instanceof \Illuminate\Database\Eloquent\Model) {
                $key = $value->getKey();
                [$attributes, $cutAttributes] = $this->entries($value->getAttributes(), $depth);
                [$relations, $cutRelations] = $this->entries($value->getRelations(), $depth);
                $hidden = $value->getHidden();
                return [
                    'type' => 'model',
                    'class' => $class,
                    'id' => $id,
                    'key' => $key === null || \is_int($key) || \is_string($key) ? $key : (\is_float($key) ? $key : (string) \json_encode($key)),
                    'exists' => (bool) $value->exists,
                    'attributes' => $attributes,
                    'relations' => $relations,
                    'truncated' => $cutAttributes || $cutRelations,
                ] + ($hidden === [] ? [] : ['hidden' => \array_values(\array_map('strval', $hidden))]);
            }
            if ($value instanceof \Illuminate\Support\Collection) {
                $all = $value->all();
                [$items, $truncated] = $this->entries($all, $depth);
                return ['type' => 'collection', 'class' => $class, 'id' => $id, 'count' => \count($all), 'items' => $items, 'truncated' => $truncated];
            }
            $properties = [];
            $truncated = false;
            foreach (\get_mangled_object_vars($value) as $mangled => $property) {
                if (\count($properties) >= $this->limits['items']) {
                    $truncated = true;
                    break;
                }
                $mangled = (string) $mangled;
                $visibility = 'public';
                $name = $mangled;
                if ($mangled !== '' && $mangled[0] === "\0") {
                    $parts = \explode("\0", $mangled, 3);
                    $visibility = $parts[1] === '*' ? 'protected' : 'private';
                    $name = $parts[2] ?? $mangled;
                }
                $this->bytes += \strlen($name);
                $node = $this->encode($property, $depth + 1);
                $properties[] = ['name' => $name, 'visibility' => $visibility, 'value' => $node];
                if ($node['type'] === 'truncated' && $node['reason'] === 'size') {
                    $truncated = true;
                    break;
                }
            }
            return ['type' => 'object', 'class' => $class, 'id' => $id, 'properties' => $properties, 'truncated' => $truncated];
        } finally {
            unset($this->path[$id]);
        }
    }

    /** @return array{0: list<array{key: int|string, value: array}>, 1: bool} */
    private function entries(array $values, int $depth): array
    {
        $items = [];
        foreach ($values as $key => $item) {
            if (\count($items) >= $this->limits['items']) {
                return [$items, true];
            }
            $this->bytes += \is_string($key) ? \strlen($key) : 8;
            $node = $this->encode($item, $depth + 1);
            $items[] = ['key' => $key, 'value' => $node];
            if ($node['type'] === 'truncated' && $node['reason'] === 'size') {
                return [$items, true];
            }
        }
        return [$items, false];
    }
}

/** Turns a scratchpad into code eval() can run, returning its last expression. */
final class Source
{
    public static function prepare(string $code): string
    {
        // Strip a leading "<?php" but keep what precedes and follows it, so line numbers don't move.
        $code = (string) \preg_replace('/^(\s*)<\?php(?=\s|$)/i', '$1', $code, 1);
        if (self::firstToken($code) === null) {
            return 'return null;'; // eval() of nothing returns false
        }
        return self::withReturn($code) ?? $code;
    }

    /** Rewrites the last top-level expression statement into a return; null when there is none to rewrite (or the
     *  code returns there already). */
    private static function withReturn(string $code, bool $terminated = false): ?string
    {
        $prefix = '<?php ';
        $tokens = \token_get_all($prefix . $code);
        $offset = -\strlen($prefix);
        $depth = 0;
        $semicolons = [];
        $braces = [];
        $lastEnd = null;
        $last = null;
        foreach ($tokens as $token) {
            $text = \is_array($token) ? $token[1] : $token;
            $kind = \is_array($token) ? $token[0] : $token;
            $offset += \strlen($text);
            if ($offset <= 0) {
                continue;
            }
            if (\in_array($kind, [\T_WHITESPACE, \T_COMMENT, \T_DOC_COMMENT], true)) {
                continue;
            }
            if (\in_array($kind, [\T_CLOSE_TAG, \T_INLINE_HTML, \T_OPEN_TAG, \T_OPEN_TAG_WITH_ECHO], true)) {
                return null;
            }
            if (\in_array($kind, ['{', '(', '[', \T_CURLY_OPEN, \T_DOLLAR_OPEN_CURLY_BRACES, \T_ATTRIBUTE], true)) {
                $depth++;
            } elseif (\in_array($kind, ['}', ')', ']'], true)) {
                $depth--;
                if ($depth === 0 && $kind === '}') {
                    $braces[] = $offset;
                }
            } elseif ($kind === ';' && $depth === 0) {
                $semicolons[] = $offset;
            }
            $last = $kind;
            $lastEnd = $offset;
        }
        if ($last === null || $depth !== 0) {
            return null;
        }
        if ($last !== ';') {
            // `$a + 1` without its semicolon, or a block that may be an expression (`match (…) { … }`).
            return $terminated ? null : self::withReturn(\substr($code, 0, $lastEnd) . ';' . \substr($code, $lastEnd), true);
        }
        $end = \array_pop($semicolons);
        $start = $semicolons === [] ? 0 : \end($semicolons);
        $starts = \array_reverse(\array_filter($braces, static fn (int $at) => $at > $start && $at < $end));
        $starts[] = $start;
        foreach ($starts as $at) {
            $statement = \substr($code, $at, $end - $at);
            $first = self::firstToken($statement);
            if ($first === null || $first === ';') {
                continue;
            }
            if ($first === \T_RETURN) {
                return null;
            }
            $candidate = \substr($code, 0, $at) . 'return ' . \substr($code, $at);
            try {
                \token_get_all($prefix . $candidate, \TOKEN_PARSE);
                return $candidate;
            } catch (\ParseError) {
                // Not a statement start that takes an expression: try the one before.
            }
        }
        return null;
    }

    private static function firstToken(string $statement): int|string|null
    {
        foreach (\token_get_all('<?php ' . $statement) as $i => $token) {
            $kind = \is_array($token) ? $token[0] : $token;
            if ($i === 0 || \in_array($kind, [\T_WHITESPACE, \T_COMMENT, \T_DOC_COMMENT], true)) {
                continue;
            }
            return $kind;
        }
        return null;
    }
}

/** Short class names (`User`) for the project's own classes, like tinker's aliases. */
final class Aliases
{
    /** @var array<string, list<string>>|null short name => classes */
    private static ?array $index = null;

    public static function register(): void
    {
        if (!\class_exists(\Composer\Autoload\ClassLoader::class, false)) {
            return;
        }
        \spl_autoload_register([self::class, 'load']);
    }

    public static function load(string $class): void
    {
        if (\str_contains($class, '\\')) {
            return;
        }
        $candidates = self::index()[\strtolower($class)] ?? [];
        \usort($candidates, static fn (string $a, string $b) => self::rank($a) <=> self::rank($b) ?: \strcmp($a, $b));
        foreach ($candidates as $candidate) {
            if (\class_exists($candidate) || \interface_exists($candidate, false) || \enum_exists($candidate, false)) {
                \class_alias($candidate, $class);
                return;
            }
        }
    }

    private static function rank(string $class): int
    {
        return \str_starts_with($class, 'App\\Models\\') ? 0 : (\str_starts_with($class, 'App\\') ? 1 : 2);
    }

    private static function index(): array
    {
        if (self::$index !== null) {
            return self::$index;
        }
        $index = [];
        $add = static function (string $class) use (&$index): void {
            $short = \strtolower(\substr((string) \strrchr('\\' . $class, '\\'), 1));
            $index[$short][] = $class;
        };
        foreach (\Composer\Autoload\ClassLoader::getRegisteredLoaders() as $loader) {
            foreach ($loader->getClassMap() as $class => $file) {
                if (!self::isVendor($file)) {
                    $add($class);
                }
            }
            foreach ($loader->getPrefixesPsr4() as $prefix => $dirs) {
                foreach ($dirs as $dir) {
                    if (self::isVendor($dir) || !\is_dir($dir)) {
                        continue;
                    }
                    $root = \rtrim((string) \realpath($dir), '/\\');
                    $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS));
                    foreach ($files as $file) {
                        if ($file->isFile() && $file->getExtension() === 'php') {
                            $relative = \substr($file->getPathname(), \strlen($root) + 1, -4);
                            $add($prefix . \str_replace(['/', '\\'], '\\', $relative));
                        }
                    }
                }
            }
        }
        foreach ($index as $short => $classes) {
            $index[$short] = \array_values(\array_unique($classes));
        }
        return self::$index = $index;
    }

    private static function isVendor(string $path): bool
    {
        // Composer's paths look like <vendor>/composer/../../src: resolve them first.
        return \str_contains(\str_replace('\\', '/', \realpath($path) ?: $path), '/vendor/');
    }
}

/** Evaluates the code in a closure of its own, outside any class: no access to the loader's variables, `$this`
 *  or a class scope. */
function evaluate(string $code): mixed
{
    Run::$userFile = __FILE__ . '(' . (__LINE__ + 1) . ") : eval()'d code";
    return (static function () { return eval(\func_get_arg(0)); })($code);
}

/** Requires a file in a scope of its own. */
function isolatedRequire(string $file): mixed
{
    return (static function () { return require \func_get_arg(0); })($file);
}

function run(string $code, array $options): void
{
    Channel::open((string) $options['marker']);
    $options['marker'] = '';
    Run::$limits = (array) $options['limits'];
    Run::$name = (string) $options['scratchpadName'];
    Run::$loaderFile = __FILE__;
    Run::$scriptFile = (string) \preg_replace("/\\(\\d+\\) : eval\\(\\)'d code$/", '', __FILE__);
    $rollback = (bool) $options['rollback'];
    $root = $options['root'] ?? null;
    if ($root !== null) {
        Run::$roots = \array_values(\array_unique(\array_filter([$root, \realpath($root)], 'is_string')));
    }

    if ((int) $options['timeoutSeconds'] > 0) {
        \set_time_limit((int) $options['timeoutSeconds']);
    }
    \register_shutdown_function([Run::class, 'shutdown']);
    // Echoed text streams as output events; chunk size 1 flushes on every write, keeping the order with events.
    \ob_start(static function (string $buffer): string {
        if ($buffer !== '') {
            Channel::emit(['type' => 'output', 'stream' => 'stdout', 'text' => $buffer]);
        }
        return '';
    }, 1);

    $app = null;
    if ($root !== null) {
        if (!\is_dir($root) || !@\chdir($root)) {
            Run::$phase = 'stopped';
            Channel::status('bootFailed', 'Not a folder: ' . $root);
            return;
        }
        $autoload = $root . '/vendor/autoload.php';
        if (!\is_file($autoload) && \is_file($root . '/composer.json')) {
            Run::$phase = 'stopped';
            Channel::status('vendorMissing');
            return;
        }
        try {
            if (\is_file($autoload)) {
                isolatedRequire($autoload);
                if (\is_file($root . '/bootstrap/app.php') && \class_exists(\Illuminate\Foundation\Application::class)) {
                    $app = isolatedRequire($root . '/bootstrap/app.php');
                    if (!$app instanceof \Illuminate\Foundation\Application) {
                        throw new \UnexpectedValueException('bootstrap/app.php did not return the application');
                    }
                    $app->make(\Illuminate\Contracts\Console\Kernel::class)->bootstrap();
                }
            }
        } catch (\Throwable $e) {
            Run::$phase = 'stopped';
            Channel::status('bootFailed', \get_class($e) . ': ' . $e->getMessage());
            return;
        }
    }

    Run::$phase = 'run';
    Channel::status('started', \PHP_VERSION);

    if ($app !== null && $app->bound('db') && $app->bound('events')) {
        Run::$db = $app['db'];
        $events = $app['events'];
        $events->listen(\Illuminate\Database\Events\QueryExecuted::class, static function ($query): void {
            Run::query($query);
        });
        if ($rollback) {
            $events->listen(\Illuminate\Database\Events\ConnectionEstablished::class, static function ($event): void {
                Run::protect($event->connection);
            });
            foreach ($app['db']->getConnections() as $connection) {
                try {
                    Run::protect($connection);
                } catch (\Throwable) {
                    // Reported when the code uses the connection.
                }
            }
            try {
                $app['db']->connection();
            } catch (\Throwable) {
                // Same: the default connection fails when the code uses it.
            }
        }
    } elseif ($rollback) {
        Channel::status('rollbackUnavailable');
    }

    if (\class_exists(\Symfony\Component\VarDumper\VarDumper::class)) {
        unset($_SERVER['VAR_DUMPER_FORMAT']);
        \Symfony\Component\VarDumper\VarDumper::setHandler(static function ($value) {
            Run::dump($value);
            return $value;
        });
    }
    if (!\function_exists('dump')) {
        eval('function dump(mixed ...$values): mixed { foreach ($values as $value) { \SuiteCode\Run::dump($value); } return $values[0] ?? null; }');
    }
    if (!\function_exists('dd')) {
        eval('function dd(mixed ...$values): never { foreach ($values as $value) { \SuiteCode\Run::dump($value); } exit(0); }');
    }
    Aliases::register();

    try {
        $value = evaluate(Source::prepare($code));
        Channel::emit(['type' => 'result', 'node' => (new Encoder(Run::$limits))->encode($value)]);
    } catch (\Throwable $e) {
        Channel::emit(Run::exception($e));
    }
}
