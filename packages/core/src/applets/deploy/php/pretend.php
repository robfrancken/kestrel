<?php

// The deploy applet's migration preview (deploy applet design §3.5). Piped to `php` in a new release, before anything
// live changes: it boots the release's console kernel (with the shared .env, so it reaches the real database exactly
// as the app will), lists the migrations the database hasn't run, and runs each one's up() while every configured
// connection is in Laravel's pretend mode, which records the SQL and bindings instead of sending them. It prints one
// `migrations` event, framed with the run's marker (argv[1]), and always exits 0: a failed preview is reported in the
// event, and the deploy can still go on. PHP 8.1+, no dependencies beyond the app's own.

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

try {
    $root = getcwd();
    if ($root === false || !is_file($root . '/vendor/autoload.php') || !is_file($root . '/bootstrap/app.php')) {
        $failed('The release has no vendor/autoload.php or bootstrap/app.php to boot.');
        exit(0);
    }
    require $root . '/vendor/autoload.php';
    $app = require $root . '/bootstrap/app.php';
    $app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();

    $migrator = $app->make('migrator');
    $repository = $migrator->getRepository();
    $tableMissing = !$repository->repositoryExists();
    $ran = $tableMissing ? [] : $repository->getRan();
    $files = $migrator->getMigrationFiles(array_merge($migrator->paths(), [$app->databasePath('migrations')]));
    $pendingFiles = array_filter($files, static fn (string $name): bool => !in_array($name, $ran, true), ARRAY_FILTER_USE_KEY);

    $db = $app->make('db');
    $connections = array_keys((array) $app->make('config')->get('database.connections', []));
    $default = $db->connection();

    $pending = [];
    foreach ($pendingFiles as $name => $file) {
        // The migrator's own resolver (anonymous and class migrations alike) is protected: call it in its scope.
        $migration = (fn (string $path): object => $this->resolvePath($path))->call($migrator, $file);
        // Every configured connection pretends, not only the migration's own, so a migration that reaches another
        // connection sends it nothing either. A connection that can't be resolved here is left out.
        $pretending = [];
        $own = $migration->getConnection() ?? $default->getName();
        foreach (array_unique([$own, ...$connections]) as $connectionName) {
            try {
                $pretending[] = $db->connection($connectionName);
            } catch (Throwable) {
                continue;
            }
        }
        $up = static function () use ($migration): void {
            if (method_exists($migration, 'up')) {
                $migration->up();
            }
        };
        $logs = [];
        $run = $up;
        foreach (array_reverse($pretending) as $connection) {
            $inner = $run;
            $run = static function () use ($connection, $inner, &$logs): void {
                $logs[$connection->getName()] = $connection->pretend(static fn () => $inner());
            };
        }
        $run();
        $statements = [];
        foreach ($pretending as $connection) {
            foreach ($logs[$connection->getName()] ?? [] as $query) {
                $statements[] = [
                    'sql' => (string) $query['query'],
                    'bindings' => array_values(array_map($binding, (array) ($query['bindings'] ?? []))),
                ];
            }
        }
        $pending[] = ['name' => $name, 'statements' => $statements];
    }

    $emit(['driver' => $default->getDriverName(), 'pending' => $pending, 'tableMissing' => $tableMissing, 'error' => null]);
} catch (Throwable $error) {
    $message = strtok($error->getMessage(), "\n");
    $failed(get_class($error) . ': ' . ($message === false ? '' : substr($message, 0, 500)));
}
exit(0);
