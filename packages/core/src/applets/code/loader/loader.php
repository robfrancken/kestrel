<?php

// Run-code design §3.2 (with the §10 amendments): the loader every code run evaluates before calling
// \SuiteCode\run($code, $options). One file, no dependencies, PHP 8.1+. It bootstraps the project (Composer, then
// Laravel when there is one), captures queries, dumps and echoed output, optionally wraps the run in database
// transactions that are rolled back, evaluates the code and encodes its value with a bounded encoder. Everything it
// reports is a framed line on STDOUT: "\x1e<marker>\x1f<JSON>\n" (§3.4), written past the output buffer. The query-lens
// design (§3.2, §5.1–§5.5) adds the query facts and the levels: Read-only, Dry run and Apply run inside guarded
// transactions (Read-only also makes the database refuse writes), and Apply commits only writes its dry run made.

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
    /** 'readOnly', 'dryRun', 'write' or 'apply'. */
    public static string $level = 'write';
    /** The code threw: its run didn't end normally. */
    public static bool $threw = false;
    /** The output buffer level of the loader's own buffer. */
    public static int $buffer = 0;
    /** @var array<int, true> connections the run tried to protect, by spl_object_id */
    private static array $seen = [];
    /** @var array<int, object> connections inside the run's transaction, by spl_object_id */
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
        $rows = Writes::$enabled ? Writes::record((string) $event->connectionName, (string) $event->sql, (string) $connection->getDriverName()) : null;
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
            'rows' => $rows,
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

    public static function isProtected(object $connection): bool
    {
        return isset(self::$protected[\spl_object_id($connection)]);
    }

    /** Protects a database connection (§5.2, §5.3): Read-only's session statement first, then the guards, then the
     *  transaction. Once per connection object: established again means it reconnected, and its transaction is gone. */
    public static function protect(object $connection): void
    {
        $id = \spl_object_id($connection);
        if (isset(self::$seen[$id])) {
            Guard::lose($connection);
        }
        self::$seen[$id] = true;
        try {
            $pdo = $connection->getPdo();
            if (self::$level === 'readOnly') {
                Guard::readOnly($connection, $pdo);
            } else {
                Writes::count($connection, $pdo);
            }
            Guard::install($connection);
            if ($connection->transactionLevel() === 0) {
                $connection->beginTransaction();
            }
        } catch (\Throwable $e) {
            // Never let the code write outside the transaction: the connection stays unusable for this run.
            self::unusable($connection, $e instanceof ProtectionException ? $e : new \RuntimeException('Could not start the rollback transaction: ' . $e->getMessage(), 0, $e));
            throw $e;
        }
        self::$protected[$id] = $connection;
    }

    /** Every later use of the connection throws $e. */
    public static function unusable(object $connection, \Throwable $e): void
    {
        $fail = static fn () => throw $e;
        $connection->setPdo($fail)->setReadPdo($fail);
    }

    /** Rolls back every protected connection. */
    private static function rollBackAll(): void
    {
        Guard::$own = true;
        foreach (self::$protected as $connection) {
            try {
                if ($connection->transactionLevel() > 0) {
                    $connection->rollBack(0);
                }
            } catch (\Throwable) {
                // A connection that failed mid-run has nothing left to keep: the database drops an open
                // transaction with the connection.
            }
        }
        Guard::$own = false;
    }

    /** Ends the protected connections' transactions and says honestly how (§5.3, §5.5): `rolledBack` only when every
     *  one was still inside its transaction, `applied` only when an Apply's writes matched. */
    private static function endTransactions(bool $normal): void
    {
        if (self::$protected === []) {
            return;
        }
        $kept = true;
        foreach (self::$protected as $connection) {
            if (!Guard::stillInTransaction($connection)) {
                Guard::reportLost($connection);
                $kept = false;
            }
            // A transaction of the code's own still open is not a normal end: it would never have committed.
            $normal = $normal && $connection->transactionLevel() === 1;
        }
        if (self::$level === 'apply' && $kept && $normal) {
            if (Writes::matches()) {
                self::commitAll();
                return;
            }
            self::rollBackAll();
            Channel::status('applyMismatch');
            return;
        }
        self::rollBackAll();
        if ($kept) {
            Channel::status('rolledBack');
        }
    }

    /** Apply (§5.5): commits the connections with writes, in the order of their first write, through Laravel's commit()
     *  so after-commit callbacks run; rolls back the others. */
    private static function commitAll(): void
    {
        $byName = [];
        foreach (self::$protected as $connection) {
            $byName[(string) $connection->getName()] = $connection;
        }
        $committed = [];
        foreach (Writes::connections() as $name) {
            $connection = $byName[$name] ?? null;
            if ($connection === null) {
                continue;
            }
            Guard::$own = true;
            try {
                $connection->commit();
            } catch (\Throwable $e) {
                if (Guard::inTransaction($connection)) {
                    // This commit failed: what committed before it stays, the rest rolls back.
                    Guard::$own = false;
                    self::rollBackAll();
                    $committed === [] ? Channel::status('applyFailed') : Channel::status('applyFailed', \implode(',', $committed));
                    Channel::emit(self::exception($e));
                    return;
                }
                // It committed; an after-commit callback threw.
                Channel::emit(self::exception($e));
            } finally {
                Guard::$own = false;
            }
            $committed[] = $name;
        }
        self::rollBackAll();
        Channel::status('applied', \implode(',', $committed));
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
        // The code's own buffers first; the loader's stays, so after-commit callbacks still print as output events.
        self::endBuffers(self::$buffer);
        if (Writes::$enabled) {
            Channel::emit(['type' => 'writes', 'items' => Writes::items()]);
        }
        $fatal = self::fatalError();
        self::endTransactions(!self::$threw && $fatal === null);
        self::endBuffers(0);
        // A fatal error (a timeout, memory) is not a normal end: no 'complete', the run finishes 'failed'.
        if ($fatal === null) {
            Channel::status('complete');
        }
    }

    private static function endBuffers(int $level): void
    {
        while (\ob_get_level() > $level) {
            if (!@\ob_end_flush()) {
                break;
            }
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
        [$file, $line] = [self::mapFile($e->getFile()), $e->getLine()];
        if (self::hiddenFile($e->getFile())) {
            // The loader threw it (a protection exception): point at the code's line instead.
            $at = \array_values(\array_filter($trace, static fn (array $frame) => $frame['file'] !== null && !$frame['vendor']))[0] ?? $trace[0] ?? null;
            [$file, $line] = [$at['file'] ?? null, $at['line'] ?? null];
        }
        return [
            'type' => 'exception',
            'class' => \get_class($e),
            'message' => $e->getMessage(),
            'code' => (string) $e->getCode(),
            'file' => $file,
            'line' => $line,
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

/** Thrown into the code when a protected run refuses something (§5.3). */
final class ProtectionException extends \RuntimeException
{
}

/** Keeps protected connections inside the run's transaction (§5.2, §5.3). Guards against accidents; not a sandbox. */
final class Guard
{
    /** Set while the loader itself commits or rolls back. */
    public static bool $own = false;
    /** @var array<int, true> connections whose transaction ended under the run, by spl_object_id */
    private static array $lost = [];

    /** Runs the session statement that makes the database refuse writes, on the raw PDO so it never shows as a query. */
    public static function readOnly(object $connection, \PDO $pdo): void
    {
        $driver = (string) $connection->getDriverName();
        $pdo->exec(match ($driver) {
            'mysql', 'mariadb' => 'SET SESSION TRANSACTION READ ONLY',
            'pgsql' => 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
            'sqlite' => 'PRAGMA query_only = ON',
            default => throw new ProtectionException("Read-only runs don't support {$driver}"),
        });
    }

    /** Checks each statement before it runs, on Laravel versions with beforeExecuting. */
    public static function install(object $connection): void
    {
        if (\method_exists($connection, 'beforeExecuting')) {
            $connection->beforeExecuting(static function ($sql, $bindings, $connection): void {
                Guard::before((string) $sql, $connection);
            });
        }
    }

    public static function before(string $sql, object $connection): void
    {
        if (!Run::isProtected($connection)) {
            return;
        }
        self::check($connection);
        $blocked = Statement::blocked($sql, (string) $connection->getDriverName());
        if ($blocked !== null) {
            Channel::status('statementBlocked', $blocked);
            throw new ProtectionException(match ($blocked) {
                Statement::EXECUTABLE_COMMENT => "A protected run can't contain executable comments (/*! … */ or /*M! … */)",
                Statement::UNREADABLE => "A protected run only allows statements that start with a keyword",
                default => "A protected run doesn't allow {$blocked}",
            });
        }
    }

    /** After each statement (and before, where Laravel allows): throws when the connection's transaction is gone. */
    public static function check(object $connection): void
    {
        if (Run::isProtected($connection) && !self::inTransaction($connection)) {
            self::lose($connection);
        }
    }

    /** TransactionCommitting: refuses an outermost commit the loader didn't start (balanced DB::transaction() calls
     *  only release savepoints). */
    public static function committing(object $connection): void
    {
        if (!self::$own && Run::isProtected($connection)) {
            Channel::status('statementBlocked', 'COMMIT');
            throw new ProtectionException("A protected run doesn't allow COMMIT");
        }
    }

    /** TransactionRolledBack: an unbalanced rollBack() ended the run's transaction. */
    public static function rolledBack(object $connection): void
    {
        if (!self::$own && Run::isProtected($connection) && $connection->transactionLevel() === 0) {
            self::lose($connection);
        }
    }

    /** Reports the lost transaction, makes the connection unusable so nothing more runs unprotected, and throws. */
    public static function lose(object $connection): never
    {
        self::reportLost($connection);
        $e = new ProtectionException("The run's transaction on {$connection->getName()} ended: nothing more runs on it");
        Run::unusable($connection, $e);
        throw $e;
    }

    /** Emits protectionLost once per connection. */
    public static function reportLost(object $connection): void
    {
        $id = \spl_object_id($connection);
        if (!isset(self::$lost[$id])) {
            self::$lost[$id] = true;
            Channel::status('protectionLost', (string) $connection->getName());
        }
    }

    /** What the connection's PDO says; false when it can't tell. */
    public static function inTransaction(object $connection): bool
    {
        try {
            return (bool) $connection->getPdo()->inTransaction();
        } catch (\Throwable) {
            return false;
        }
    }

    /** The end-of-run check. pdo_sqlite on PHP 8.3 keeps reporting a transaction that a raw COMMIT ended, so SQLite is
     *  asked: BEGIN fails only inside a transaction (and one it starts is rolled back with the rest). */
    public static function stillInTransaction(object $connection): bool
    {
        if (isset(self::$lost[\spl_object_id($connection)]) || !self::inTransaction($connection)) {
            return false;
        }
        if ($connection->getDriverName() !== 'sqlite') {
            return true;
        }
        try {
            $connection->getPdo()->exec('BEGIN');
            return false;
        } catch (\Throwable $e) {
            return \str_contains($e->getMessage(), 'within a transaction');
        }
    }

    /** The connection that refused a write, when $e comes from a read-only transaction (SQLSTATE 25006, MySQL error
     *  1792, SQLITE_READONLY); else null. */
    public static function refusedWrite(\Throwable $e): ?string
    {
        for ($x = $e; $x !== null; $x = $x->getPrevious()) {
            if (!$x instanceof \Illuminate\Database\QueryException) {
                continue;
            }
            $info = \is_array($x->errorInfo) ? $x->errorInfo : [];
            $name = (string) $x->getConnectionName();
            try {
                $driver = self::driverOf(Run::$db?->getConnections()[$name] ?? null);
            } catch (\Throwable) {
                $driver = null;
            }
            $code = (int) ($info[1] ?? 0);
            $readOnly = ($info[0] ?? (string) $x->getCode()) === '25006'
                || $code === 1792
                || ($driver === 'sqlite' && ($code & 0xff) === 8);
            return $readOnly ? $name : null;
        }
        return null;
    }

    private static function driverOf(?object $connection): ?string
    {
        return $connection === null ? null : (string) $connection->getDriverName();
    }
}

/** The counting statement class (§5.4): each execute() records its affected rows for the query event to take. Only
 *  get_class() of the app's statements changes. */
final class CountingStatement extends \PDOStatement
{
    protected function __construct(private string $connection)
    {
    }

    public function execute(?array $params = null): bool
    {
        $ok = parent::execute($params);
        Writes::$rows[$this->connection] = $this->rowCount();
        return $ok;
    }
}

/** The writes summary (§5.4): affected rows, and totals per connection, operation and table over every statement,
 *  including those past the event cap. */
final class Writes
{
    /** Dry run, Apply and Write runs with the app's database layer count their writes. */
    public static bool $enabled = false;
    /** An Apply's dry-run writes. */
    public static array $expect = [];
    /** @var array<string, int> the last execute()'s rows per connection, until its query event takes them */
    public static array $rows = [];
    /** @var array<string, array{connection: string, operation: string, table: ?string, statements: int, rows: ?int}>
     *  in the order of each one's first statement */
    private static array $totals = [];

    /** Counts rows on the connection's statements, unless its PDO is persistent (which refuses the attribute) or the
     *  app set its own statement class. */
    public static function count(object $connection, \PDO $pdo): void
    {
        try {
            $class = $pdo->getAttribute(\PDO::ATTR_STATEMENT_CLASS)[0] ?? \PDOStatement::class;
            if (!$pdo->getAttribute(\PDO::ATTR_PERSISTENT) && $class === \PDOStatement::class) {
                $pdo->setAttribute(\PDO::ATTR_STATEMENT_CLASS, [CountingStatement::class, [(string) $connection->getName()]]);
            }
        } catch (\Throwable) {
            // Rows stay unknown.
        }
    }

    /** Adds each statement of a SQL text that ran to the totals; returns the affected rows of a text holding one write
     *  (null for reads, unknown counts and texts of several statements). */
    public static function record(string $connection, string $sql, string $driver): ?int
    {
        $rows = self::$rows[$connection] ?? null;
        unset(self::$rows[$connection]);
        $statements = Statement::writes($sql, $driver);
        // The affected rows belong to one statement only when the text holds one.
        if (\count($statements) !== 1 || $statements[0][0] === null) {
            $rows = null;
        }
        foreach ($statements as [$operation, $table]) {
            if ($operation === null) {
                continue;
            }
            $key = self::key($connection, $operation, $table);
            $total = self::$totals[$key] ?? ['connection' => $connection, 'operation' => $operation, 'table' => $table, 'statements' => 0, 'rows' => 0];
            $total['statements']++;
            $total['rows'] = $rows === null || $total['rows'] === null ? null : $total['rows'] + $rows;
            self::$totals[$key] = $total;
        }
        return $rows;
    }

    public static function items(): array
    {
        return \array_values(self::$totals);
    }

    /** @return list<string> the connections with writes, in the order of their first write */
    public static function connections(): array
    {
        return \array_values(\array_unique(\array_column(self::$totals, 'connection')));
    }

    /** Whether the totals equal the expected writes: the same keys and statements, and rows where both are known. */
    public static function matches(): bool
    {
        $expected = [];
        foreach (self::$expect as $write) {
            $expected[self::key((string) $write['connection'], (string) $write['operation'], $write['table'] ?? null)] = $write;
        }
        if (\count($expected) !== \count(self::$expect) || \count($expected) !== \count(self::$totals)) {
            return false;
        }
        foreach (self::$totals as $key => $total) {
            $write = $expected[$key] ?? null;
            if ($write === null || (int) $write['statements'] !== $total['statements']) {
                return false;
            }
            if ($total['rows'] !== null && isset($write['rows']) && (int) $write['rows'] !== $total['rows']) {
                return false;
            }
        }
        return true;
    }

    private static function key(string $connection, string $operation, ?string $table): string
    {
        return (string) \json_encode([$connection, $operation, $table]);
    }
}

/**
 * The leading keywords of each statement in a SQL text (§5.3, §5.4), read after comments and parentheses: whether a
 * protected run must refuse it, and which write it is. Reads SQL; never runs it.
 */
final class Statement
{
    /** The detail of a refused executable comment: MySQL and MariaDB run or skip its content by the server's version. */
    public const EXECUTABLE_COMMENT = '/*!';
    /** The detail of a refused statement that doesn't start with a word, which the guard can't read. */
    public const UNREADABLE = '?';
    /**
     * How a server may read quoted text, as backslash escapes in '' and "" quotes: MySQL and MariaDB by default, with
     * NO_BACKSLASH_ESCAPES and with ANSI_QUOTES; Postgres with standard_conforming_strings on and off (its E'' strings
     * always escape, its "" names never). A protected run checks a statement any of them would split off.
     */
    private const READINGS = [
        'mysql' => [["'" => true, '"' => true], ["'" => false, '"' => false], ["'" => true, '"' => false]],
        'pgsql' => [["'" => false, '"' => false], ["'" => true, '"' => false]],
    ];
    /**
     * The first keywords of the statements MySQL and MariaDB commit implicitly before running
     * (https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html,
     * https://mariadb.com/kb/en/sql-statements-that-cause-an-implicit-commit/): DDL, account management, table locks
     * and administration. `CREATE` / `DROP TEMPORARY TABLE`, `RESET PERSIST` and `LOAD DATA` don't commit.
     */
    private const IMPLICIT_COMMIT = [
        'ALTER', 'CREATE', 'DROP', 'RENAME', 'TRUNCATE', 'GRANT', 'REVOKE', 'INSTALL', 'UNINSTALL', 'LOCK', 'UNLOCK',
        'ANALYZE', 'CACHE', 'CHECK', 'FLUSH', 'OPTIMIZE', 'REPAIR', 'RESET', 'CHANGE', 'LOAD', 'START', 'STOP',
    ];
    /** MySQL and MariaDB statements that run other SQL a guard can't read: a stored procedure (which can commit or run
     *  DDL), a prepared statement, and a compound statement outside a routine (MariaDB), whose body holds semicolons
     *  the guard would split at. BEGIN [NOT ATOMIC] is refused as transaction control. A labelled compound statement
     *  (l1: LOOP …) still ends in a piece that starts with END, refused too, or with REPEAT's UNTIL. */
    private const RUNS_OTHER_SQL = ['CALL', 'PREPARE', 'EXECUTE', 'IF', 'CASE', 'LOOP', 'REPEAT', 'UNTIL', 'WHILE', 'FOR'];
    /** Session variables that would end or loosen the run's transaction. */
    private const SET_VARIABLES = [
        'TRANSACTION', 'CHARACTERISTICS', 'AUTOCOMMIT', 'TRANSACTION_READ_ONLY', 'TX_READ_ONLY',
        'DEFAULT_TRANSACTION_READ_ONLY',
    ];
    /** Second keywords a refused statement's detail keeps ('CREATE TABLE'); identifiers never go into it. */
    private const DETAIL_WORDS = [
        'TABLE', 'TABLES', 'INDEX', 'VIEW', 'DATABASE', 'SCHEMA', 'TRIGGER', 'EVENT', 'FUNCTION', 'PROCEDURE', 'USER',
        'ROLE', 'SERVER', 'TABLESPACE', 'SEQUENCE', 'PLUGIN', 'INSTANCE', 'PASSWORD', 'TRANSACTION', 'WORK', 'REPLICA',
        'SLAVE', 'MASTER', 'REPLICATION', 'GROUP_REPLICATION', 'PRIVILEGES', 'LOGS', 'STATUS', 'HOSTS', 'QUERY',
    ];

    /**
     * The first refused statement's leading keywords ('COMMIT', 'CREATE TABLE'), or EXECUTABLE_COMMENT on MySQL and
     * MariaDB, or null when a protected run allows every statement in $sql.
     */
    public static function blocked(string $sql, string $driver): ?string
    {
        $mysql = $driver === 'mysql' || $driver === 'mariadb';
        if (!\str_contains($sql, ';') && (!$mysql || !\str_contains($sql, '/*'))) {
            // One statement, without a comment that could be executable: its first keywords decide.
            return self::blockedStatement((new StatementReader($sql, $driver))->read(...), $mysql);
        }
        foreach (self::readings($sql, $driver) as $escapes) {
            $reader = new StatementReader($sql, $driver, $escapes);
            do {
                $blocked = self::blockedStatement($reader->read(...), $mysql);
                if ($blocked !== null) {
                    return $blocked;
                }
            } while ($reader->next());
            if ($reader->executable) {
                return self::EXECUTABLE_COMMENT;
            }
        }
        return null;
    }

    /**
     * The readings of $sql a check must cover (READINGS, or the driver's default where it has none). They differ only
     * in backslashes, so one reading does for SQL without any.
     *
     * @return list<array<string, bool>|null>
     */
    private static function readings(string $sql, string $driver): array
    {
        $mysql = $driver === 'mysql' || $driver === 'mariadb';
        return \str_contains($sql, '\\') ? self::READINGS[$mysql ? 'mysql' : $driver] ?? [null] : [null];
    }

    private static function blockedStatement(\Closure $read, bool $mysql): ?string
    {
        $words = [];
        while (\count($words) < 6 && ($token = $read()) !== null) {
            if ($token === ['punct', '('] && $words === []) {
                continue;
            }
            // Quoted names read like words: SET "transaction_read_only", PRAGMA "query_only".
            $words[] = $token[0] === 'word' || $token[0] === 'ident' ? ['word', \strtoupper($token[1])] : $token;
        }
        if ($words === []) {
            return null;
        }
        // Fail closed: a statement that starts with anything but a word is one this reader may have misread.
        if ($words[0][0] !== 'word') {
            return self::UNREADABLE;
        }
        $word = static fn (int $i): ?string => ($words[$i][0] ?? null) === 'word' ? $words[$i][1] : null;
        $detail = static fn (): string => $word(0) . (\in_array($word(1), self::DETAIL_WORDS, true) ? ' ' . $word(1) : '');
        switch ($word(0)) {
            case 'BEGIN':
            case 'COMMIT':
            case 'END':
            case 'ABORT':
                return $detail();
            case 'START':
                if ($word(1) === 'TRANSACTION') {
                    return 'START TRANSACTION';
                }
                break;
            case 'PREPARE':
                // Postgres two-phase commit: the run's transaction is prepared to commit later and leaves the
                // session. COMMIT PREPARED and ROLLBACK PREPARED are refused as COMMIT and ROLLBACK.
                if ($word(1) === 'TRANSACTION') {
                    return 'PREPARE TRANSACTION';
                }
                break;
            case 'ROLLBACK':
                $to = $word(1) === 'TO' || (\in_array($word(1), ['WORK', 'TRANSACTION'], true) && $word(2) === 'TO');
                return $to ? null : $detail();
            case 'SET':
                // Account changes commit implicitly on MySQL and MariaDB.
                if ($mysql && $word(1) === 'PASSWORD') {
                    return 'SET PASSWORD';
                }
                if ($mysql && $word(1) === 'DEFAULT' && $word(2) === 'ROLE') {
                    return 'SET DEFAULT ROLE';
                }
                return self::blockedSet($words);
            case 'RESET':
                // Postgres: back to the server's default, which may be read-write.
                if (!$mysql && ($word(1) === 'ALL' || \in_array($word(1), self::SET_VARIABLES, true))) {
                    return 'RESET ' . $word(1);
                }
                break;
            case 'PRAGMA':
                $name = $word(1) !== null && ($words[2][1] ?? null) === '.' ? $word(3) : $word(1);
                return $name === 'QUERY_ONLY' ? 'PRAGMA QUERY_ONLY' : null;
        }
        if ($mysql && \in_array($word(0), self::RUNS_OTHER_SQL, true)) {
            return $word(0);
        }
        if (!$mysql || !\in_array($word(0), self::IMPLICIT_COMMIT, true)) {
            return null;
        }
        $allowed = match ($word(0)) {
            'CREATE', 'DROP' => $word(1) === 'TEMPORARY',
            'RESET' => $word(1) === 'PERSIST',
            'LOAD' => $word(1) === 'DATA' || $word(1) === 'XML',
            'START', 'STOP' => !\in_array($word(1), ['REPLICA', 'SLAVE', 'GROUP_REPLICATION'], true),
            default => false,
        };
        return $allowed ? null : $detail();
    }

    /**
     * Each statement's write operation (null for a read) and table, in order; empty statements are left out. Reads
     * such as select, show, explain and read-only pragmas aren't writes. Every reading the guard checks counts: a
     * statement appears as often as the reading that finds it most often does, so a dry run shows each write any
     * server mode would run, and the Apply that repeats it counts the same.
     *
     * @return list<array{0: ?string, 1: ?string}>
     */
    public static function writes(string $sql, string $driver): array
    {
        // Without a semicolon there is one statement, and its first tokens are enough.
        $several = \str_contains($sql, ';');
        $writes = [];
        $most = [];
        foreach (self::readings($sql, $driver) as $escapes) {
            $reader = new StatementReader($sql, $driver, $escapes);
            $found = [];
            do {
                $write = self::write($reader->read(...));
                if ($write === null) {
                    continue;
                }
                $key = (string) \json_encode($write);
                $found[$key] = ($found[$key] ?? 0) + 1;
                if ($found[$key] > ($most[$key] ?? 0)) {
                    $most[$key] = $found[$key];
                    $writes[] = $write;
                }
            } while ($several && $reader->next());
        }
        return $writes;
    }

    /** @return array{0: ?string, 1: ?string}|null one statement's write, or null when it is empty */
    private static function write(\Closure $read): ?array
    {
        $token = $read();
        if ($token === null) {
            return null;
        }
        while ($token === ['punct', '(']) {
            $token = $read();
        }
        if (self::word($token) === 'WITH') {
            $token = self::afterWith($read);
        }
        $keyword = self::word($token);
        return match ($keyword) {
            null, 'SELECT', 'SHOW', 'EXPLAIN', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE' => [null, null],
            'PRAGMA' => self::pragmaWrites($read) ? ['other', null] : [null, null],
            'INSERT', 'REPLACE', 'MERGE' => ['insert', self::tableAfter($read, ['LOW_PRIORITY', 'DELAYED', 'HIGH_PRIORITY', 'IGNORE', 'INTO'])],
            'UPDATE' => ['update', self::tableAfter($read, ['LOW_PRIORITY', 'IGNORE', 'ONLY'])],
            'DELETE' => ['delete', self::tableAfterKeyword($read, 'FROM', \PHP_INT_MAX)],
            'TRUNCATE' => ['truncate', self::tableAfter($read, ['TABLE', 'ONLY'])],
            'CREATE', 'ALTER', 'DROP', 'RENAME', 'COMMENT' => ['ddl', self::tableAfterKeyword($read, 'TABLE', 8)],
            default => ['other', null],
        };
    }

    private static function word(?array $token): ?string
    {
        return $token !== null && $token[0] === 'word' ? \strtoupper($token[1]) : null;
    }

    /** The token after a WITH list: name [(columns)] AS [NOT] [MATERIALIZED] (query), … */
    private static function afterWith(\Closure $read): ?array
    {
        $token = $read();
        if (self::word($token) === 'RECURSIVE') {
            $token = $read();
        }
        while ($token !== null) {
            $token = $read();
            if ($token === ['punct', '(']) {
                self::skipGroup($read);
                $token = $read();
            }
            while (\in_array(self::word($token), ['AS', 'NOT', 'MATERIALIZED'], true)) {
                $token = $read();
            }
            if ($token !== ['punct', '(']) {
                return $token;
            }
            self::skipGroup($read);
            $token = $read();
            if ($token !== ['punct', ',']) {
                return $token;
            }
            $token = $read();
        }
        return null;
    }

    /** Reads up to the parenthesis that closes the one just read. */
    private static function skipGroup(\Closure $read): void
    {
        $depth = 1;
        while ($depth > 0 && ($token = $read()) !== null) {
            if ($token[0] === 'punct') {
                $depth += $token[1] === '(' ? 1 : ($token[1] === ')' ? -1 : 0);
            }
        }
    }

    /** The table after the modifiers in $skip (and SQLite's `OR <conflict>`). */
    private static function tableAfter(\Closure $read, array $skip): ?string
    {
        while (($token = $read()) !== null) {
            $word = self::word($token);
            if ($word === 'OR') {
                $read();
            } elseif (!\in_array($word, $skip, true)) {
                return self::identifier($token, $read);
            }
        }
        return null;
    }

    /** The table after the first $keyword outside parentheses, within $limit tokens. */
    private static function tableAfterKeyword(\Closure $read, string $keyword, int $limit): ?string
    {
        $depth = 0;
        for ($i = 0; $i < $limit && ($token = $read()) !== null; $i++) {
            if ($token[0] === 'punct') {
                $depth += $token[1] === '(' ? 1 : ($token[1] === ')' ? -1 : 0);
            } elseif ($depth === 0 && self::word($token) === $keyword) {
                return self::tableAfter($read, ['IF', 'NOT', 'EXISTS', 'ONLY']);
            }
        }
        return null;
    }

    /** A table name with its quotes removed and its schema kept: "public"."users" is public.users. */
    private static function identifier(array $token, \Closure $read): ?string
    {
        if ($token[0] !== 'word' && $token[0] !== 'ident') {
            return null;
        }
        $name = $token[1];
        while ($read() === ['punct', '.']) {
            $part = $read();
            if ($part === null || ($part[0] !== 'word' && $part[0] !== 'ident')) {
                break;
            }
            $name .= '.' . $part[1];
        }
        return $name;
    }

    /** Whether a PRAGMA changes something: it assigns a value, or it is one that acts. */
    private static function pragmaWrites(\Closure $read): bool
    {
        $name = null;
        while (($token = $read()) !== null) {
            if ($token === ['punct', '=']) {
                return true;
            }
            if ($token[0] === 'word') {
                $name = \strtoupper($token[1]);
            } elseif ($token !== ['punct', '.']) {
                break;
            }
        }
        return \in_array($name, ['OPTIMIZE', 'WAL_CHECKPOINT', 'INCREMENTAL_VACUUM', 'SHRINK_MEMORY'], true);
    }

    /** @param list<array{0: string, 1: string}> $words */
    private static function blockedSet(array $words): ?string
    {
        $detail = ['SET'];
        $variable = false;
        foreach (\array_slice($words, 1) as [$kind, $text]) {
            if ($kind === 'punct' && ($text === '@' || $text === '.')) {
                $variable = $variable || $text === '@';
                continue;
            }
            if ($kind !== 'word') {
                return null;
            }
            if (\in_array($text, ['SESSION', 'LOCAL', 'GLOBAL'], true)) {
                if (!$variable) {
                    $detail[] = $text;
                }
                continue;
            }
            if (!\in_array($text, self::SET_VARIABLES, true)) {
                return null;
            }
            $detail[] = $text;
            return \implode(' ', $detail);
        }
        return null;
    }

    /**
     * The tokens of a SQL text after whitespace and comments: [kind, text] with kind 'word', 'ident' (a quoted
     * identifier, unquoted), 'string', 'punct' (';' between statements) or, on MySQL and MariaDB, 'exec' for an
     * executable comment. Lazy, so a caller reads only what it needs.
     *
     * @param array<string, bool>|null $escapes whether backslashes escape in '' and "" quotes (READINGS); null for the
     *                                          driver's default
     * @return \Generator<int, array{0: string, 1: string}>
     */
    public static function tokens(string $sql, string $driver, ?array $escapes = null): \Generator
    {
        $mysql = $driver === 'mysql' || $driver === 'mariadb';
        $pgsql = $driver === 'pgsql';
        $escapes ??= ["'" => $mysql, '"' => $mysql];
        $n = \strlen($sql);
        $i = 0;
        $prefix = -1; // where a lone E or e word ends, for Postgres's E'' strings
        while (($i = self::skip($sql, $i, $mysql, $pgsql)) < $n) {
            $c = $sql[$i];
            $next = $sql[$i + 1] ?? '';
            if ($c === '/' && $next === '*') {
                // skip() stops only at an executable comment, on MySQL and MariaDB.
                yield ['exec', self::EXECUTABLE_COMMENT];
                $i = self::commentEnd($sql, $i, false);
                continue;
            }
            if ($c === "'" || $c === '"' || $c === '`') {
                $backslashes = ($escapes[$c] ?? false) || ($pgsql && $c === "'" && $prefix === $i);
                $end = self::closingQuote($sql, $i, $c, $backslashes);
                $text = \str_replace($c . $c, $c, \substr($sql, $i + 1, $end - $i - 1));
                yield [$c === "'" ? 'string' : 'ident', $text];
                $i = \min($n, $end + 1);
                continue;
            }
            // SQLite's [name] ends at the first ].
            if ($c === '[' && $driver === 'sqlite') {
                $end = \strpos($sql, ']', $i + 1);
                $end = $end === false ? $n : $end;
                yield ['ident', \substr($sql, $i + 1, $end - $i - 1)];
                $i = \min($n, $end + 1);
                continue;
            }
            // Postgres's U&"name" spells characters as Unicode escapes.
            if ($pgsql && ($c === 'U' || $c === 'u') && $next === '&' && ($sql[$i + 2] ?? '') === '"') {
                $end = self::closingQuote($sql, $i + 2, '"', false);
                $name = \str_replace('""', '"', \substr($sql, $i + 3, $end - $i - 3));
                yield ['ident', self::unicodeName($name, self::unicodeEscape($sql, $end + 1))];
                $i = \min($n, $end + 1);
                continue;
            }
            // Postgres's dollar-quote tags take the letters its names do, bytes past ASCII included.
            if ($c === '$' && $pgsql && \preg_match('/\G\$([A-Za-z\x80-\xFF_][A-Za-z\x80-\xFF_0-9]*)?\$/', $sql, $m, 0, $i) === 1) {
                $end = \strpos($sql, $m[0], $i + \strlen($m[0]));
                yield ['string', ''];
                $i = $end === false ? $n : $end + \strlen($m[0]);
                continue;
            }
            $length = \strspn($sql, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$', $i);
            // Letters outside ASCII belong to words too.
            while ($i + $length < $n && \ord($sql[$i + $length]) >= 0x80) {
                $length += 1 + \strspn($sql, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$', $i + $length + 1);
            }
            if ($length > 0) {
                $word = \substr($sql, $i, $length);
                yield ['word', $word];
                $i += $length;
                $prefix = $word === 'E' || $word === 'e' ? $i : -1;
                continue;
            }
            yield ['punct', $c];
            $i++;
        }
    }

    /**
     * Where the next token starts: past whitespace and comments, but at an executable comment on MySQL and MariaDB.
     * Postgres ends a -- comment at either line break, the others at a line feed; MySQL and MariaDB start one only
     * before whitespace or a control character, DEL included.
     */
    private static function skip(string $sql, int $i, bool $mysql, bool $pgsql): int
    {
        while (true) {
            $i += \strspn($sql, " \t\r\n\f\v", $i);
            $c = $sql[$i] ?? '';
            $next = $sql[$i + 1] ?? '';
            $after = $sql[$i + 2] ?? ' ';
            if (($c === '-' && $next === '-' && (!$mysql || \ord($after) <= 32 || $after === "\x7f")) || ($c === '#' && $mysql)) {
                $i += \strcspn($sql, $pgsql ? "\r\n" : "\n", $i);
            } elseif ($c === '/' && $next === '*' && !($mysql && ($after === '!' || (\strtoupper($after) === 'M' && ($sql[$i + 3] ?? '') === '!')))) {
                $i = self::commentEnd($sql, $i, $pgsql);
            } else {
                return $i;
            }
        }
    }

    /** The escape character of a Postgres U&"name" that ends before $i: \, or the one a UESCAPE clause after it names. */
    private static function unicodeEscape(string $sql, int $i): string
    {
        $i = self::skip($sql, $i, false, true);
        if (\preg_match('/\GUESCAPE(?![A-Za-z0-9_$\x80-\xFF])/i', $sql, $m, 0, $i) !== 1) {
            return '\\';
        }
        $i = self::skip($sql, $i + \strlen('UESCAPE'), false, true);
        return \preg_match("/\\G'([^'])'/", $sql, $m, 0, $i) === 1 ? $m[1] : '\\';
    }

    /** A U&"name" with its Unicode escapes decoded: the escape character, then 4 hex digits, + and 6, or itself. */
    private static function unicodeName(string $name, string $escape): string
    {
        $e = \preg_quote($escape, '/');
        return (string) \preg_replace_callback(
            "/{$e}(?:\\+([0-9A-Fa-f]{6})|([0-9A-Fa-f]{4})|{$e})/",
            static fn (array $m): string => $m[0] === $escape . $escape ? $escape : self::utf8((int) \hexdec(($m[1] ?? '') . ($m[2] ?? ''))),
            $name,
        );
    }

    /** A code point in UTF-8. */
    private static function utf8(int $point): string
    {
        return match (true) {
            $point < 0x80 => \chr($point),
            $point < 0x800 => \chr(0xC0 | $point >> 6) . \chr(0x80 | $point & 0x3F),
            $point < 0x10000 => \chr(0xE0 | $point >> 12) . \chr(0x80 | $point >> 6 & 0x3F) . \chr(0x80 | $point & 0x3F),
            default => \chr(0xF0 | $point >> 18) . \chr(0x80 | $point >> 12 & 0x3F) . \chr(0x80 | $point >> 6 & 0x3F) . \chr(0x80 | $point & 0x3F),
        };
    }

    /** Where the block comment starting at $start ends: past its closing mark, or the end of the SQL. Postgres nests
     *  block comments. */
    private static function commentEnd(string $sql, int $start, bool $nested): int
    {
        $n = \strlen($sql);
        if (!$nested) {
            $end = \strpos($sql, '*/', $start + 2);
            return $end === false ? $n : $end + 2;
        }
        $depth = 1;
        for ($i = $start + 2; $i < $n - 1; $i++) {
            $pair = $sql[$i] . $sql[$i + 1];
            if ($pair === '*/' || $pair === '/*') {
                $depth += $pair === '/*' ? 1 : -1;
                $i++;
                if ($depth === 0) {
                    return $i + 1;
                }
            }
        }
        return $n;
    }

    /** Where the quoted text starting at $start ends: its closing quote, or the end of the SQL. */
    private static function closingQuote(string $sql, int $start, string $quote, bool $backslashes): int
    {
        $n = \strlen($sql);
        for ($i = $start + 1; $i < $n; $i++) {
            if ($backslashes && $sql[$i] === '\\' && $quote !== '`') {
                $i++;
            } elseif ($sql[$i] === $quote) {
                if (($sql[$i + 1] ?? '') !== $quote) {
                    return $i;
                }
                $i++;
            }
        }
        return $n;
    }
}

/**
 * Reads a SQL text one statement at a time, split at each ';' outside quotes and comments: read() gives the current
 * statement's next token and null at its end, and next() moves to the following statement. Executable comments are
 * noted in $executable, never returned.
 */
final class StatementReader
{
    public bool $executable = false;
    private \Generator $tokens;

    /** @param array<string, bool>|null $escapes as in Statement::tokens() */
    public function __construct(string $sql, string $driver, ?array $escapes = null)
    {
        $this->tokens = Statement::tokens($sql, $driver, $escapes);
    }

    /** @return array{0: string, 1: string}|null */
    public function read(): ?array
    {
        for (; $this->tokens->valid(); $this->tokens->next()) {
            $token = $this->tokens->current();
            if ($token === ['punct', ';']) {
                return null;
            }
            if ($token[0] !== 'exec') {
                $this->tokens->next();
                return $token;
            }
            $this->executable = true;
        }
        return null;
    }

    /** Skips the rest of the current statement; false when no statement follows. */
    public function next(): bool
    {
        while ($this->read() !== null) {
        }
        if (!$this->tokens->valid()) {
            return false;
        }
        $this->tokens->next();
        return $this->tokens->valid();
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
    Run::$level = (string) $options['level'];
    $protected = \in_array(Run::$level, ['readOnly', 'dryRun', 'apply'], true);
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
    Run::$buffer = \ob_get_level();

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
        Writes::$enabled = Run::$level !== 'readOnly';
        Writes::$expect = (array) ($options['expectWrites'] ?? []);
        $events = $app['events'];
        $events->listen(\Illuminate\Database\Events\QueryExecuted::class, static function ($query): void {
            Run::query($query);
            Guard::check($query->connection);
        });
        if ($protected) {
            $events->listen(\Illuminate\Database\Events\ConnectionEstablished::class, static function ($event): void {
                Run::protect($event->connection);
            });
            $events->listen(\Illuminate\Database\Events\TransactionCommitting::class, static function ($event): void {
                Guard::committing($event->connection);
            });
            $events->listen(\Illuminate\Database\Events\TransactionRolledBack::class, static function ($event): void {
                Guard::rolledBack($event->connection);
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
        } else {
            $count = static function (object $connection): void {
                try {
                    Writes::count($connection, $connection->getPdo());
                } catch (\Throwable) {
                    // Reported when the code uses the connection.
                }
            };
            $events->listen(\Illuminate\Database\Events\ConnectionEstablished::class, static fn ($event) => $count($event->connection));
            foreach ($app['db']->getConnections() as $connection) {
                $count($connection);
            }
        }
    } elseif (Run::$level === 'dryRun' && !empty($options['rollbackOptional'])) {
        // The old rollback flag outside a Project (spec §5.1): plain PHP goes ahead with nothing to roll back.
        Channel::status('rollbackUnavailable');
    } elseif ($protected) {
        // Without the app's database layer nothing can be protected: fail closed before the code runs.
        Run::$phase = 'stopped';
        Channel::status(match (Run::$level) {
            'readOnly' => 'readOnlyUnavailable',
            'apply' => 'applyFailed',
            default => 'rollbackUnavailable',
        });
        return;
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
        Run::$threw = true;
        $refused = Run::$level === 'readOnly' ? Guard::refusedWrite($e) : null;
        if ($refused !== null) {
            Channel::status('readOnlyBlocked', $refused);
        }
        Channel::emit(Run::exception($e));
    }
}
