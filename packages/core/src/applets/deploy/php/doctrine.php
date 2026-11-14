<?php

// The deploy applet's migration preview for a Symfony app's Doctrine Migrations (2.66.0; deploy applet design §3.5).
// Piped to `php` in a new release, before anything live changes: it boots the app's kernel with its environment as the
// front controller loads it (the .env files, the shared ones linked into the release), asks Doctrine Migrations for the
// migrations the database hasn't run, and runs them in Doctrine's own dry run, which collects the SQL each would send
// (its schema changes and every addSql) without sending it and records nothing as run. It never creates Doctrine's
// metadata table. Doctrine's dry run doesn't stop SQL a migration's own code sends through the connection (in preUp, up
// or postUp), so the preview's session is read-only, in a transaction it rolls back: such a migration fails the
// preview rather than write, and the plan says the migrations couldn't be previewed. On SQL Server, which has no
// read-only session, nothing is previewed. It prints one `migrations` event, framed with the run's marker, and always
// exits 0: a failed preview is reported in the event, and the deploy can still go on. PHP 8.1+, no dependencies beyond
// the app's own.

// After preview-event.php, which gives it $emit, $failed and $binding.

try {
    $root = getcwd();
    if ($root === false || !is_file($root . '/vendor/autoload.php') || !is_file($root . '/src/Kernel.php')) {
        $failed('The release has no vendor/autoload.php or src/Kernel.php to boot.');
        exit(0);
    }
    require $root . '/vendor/autoload.php';
    // .env.local.php when Composer dumped one, else .env with its .env.local and per-environment files.
    if (class_exists(Symfony\Component\Dotenv\Dotenv::class) && (is_file($root . '/.env') || is_file($root . '/.env.local.php'))) {
        (new Symfony\Component\Dotenv\Dotenv())->bootEnv($root . '/.env');
    }
    $environment = (string) ($_SERVER['APP_ENV'] ?? $_ENV['APP_ENV'] ?? 'prod');
    $debug = filter_var($_SERVER['APP_DEBUG'] ?? $_ENV['APP_DEBUG'] ?? false, FILTER_VALIDATE_BOOL);
    $kernel = new App\Kernel($environment, $debug);
    $kernel->boot();

    // The migrate command's dependency factory, as the console builds it from the app's configuration.
    $command = (new Symfony\Bundle\FrameworkBundle\Console\Application($kernel))->find('doctrine:migrations:migrate');
    if ($command instanceof Symfony\Component\Console\Command\LazyCommand) {
        $command = $command->getCommand();
    }
    // DoctrineCommand::getDependencyFactory() is protected: call it in the command's own scope.
    $factory = (fn (): object => $this->getDependencyFactory())->call($command);

    $connection = $factory->getConnection();
    $platform = get_class($connection->getDatabasePlatform());
    $driver = match (true) {
        stripos($platform, 'mariadb') !== false => 'mariadb',
        stripos($platform, 'mysql') !== false => 'mysql',
        stripos($platform, 'postgres') !== false => 'pgsql',
        stripos($platform, 'sqlite') !== false => 'sqlite',
        stripos($platform, 'sqlserver') !== false => 'sqlsrv',
        default => null,
    };
    $storage = $factory->getConfiguration()->getMetadataStorageConfiguration();
    $table = $storage !== null && method_exists($storage, 'getTableName') ? $storage->getTableName() : 'doctrine_migration_versions';
    $schema = method_exists($connection, 'createSchemaManager') ? $connection->createSchemaManager() : $connection->getSchemaManager();
    $tableMissing = !$schema->tablesExist([$table]);

    $pending = [];
    if (count($factory->getMigrationRepository()->getMigrations()) > 0) {
        $latest = $factory->getVersionAliasResolver()->resolveVersionAlias('latest');
        $plan = $factory->getMigrationPlanCalculator()->getPlanUntilVersion($latest);
        if (count($plan) > 0) {
            $readOnly = match ($driver) {
                'pgsql' => 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
                'mysql', 'mariadb' => 'SET SESSION TRANSACTION READ ONLY',
                'sqlite' => 'PRAGMA query_only = ON',
                default => null,
            };
            if ($readOnly === null) {
                $failed('The Doctrine preview needs MySQL, MariaDB, PostgreSQL or SQLite, whose session it can make read-only.');
                exit(0);
            }
            $connection->executeStatement($readOnly);
            $connection->beginTransaction();
            try {
                $configuration = (new Doctrine\Migrations\MigratorConfiguration())->setDryRun(true)->setNoMigrationException(true);
                $queries = $factory->getMigrator()->migrate($plan, $configuration);
            } finally {
                if ($connection->isTransactionActive()) {
                    $connection->rollBack();
                }
            }
            foreach ($plan->getItems() as $item) {
                $name = (string) $item->getVersion();
                $statements = [];
                foreach ($queries[$name] ?? [] as $query) {
                    $statements[] = is_object($query) && method_exists($query, 'getStatement')
                        ? [
                            'sql' => (string) $query->getStatement(),
                            'bindings' => array_values(array_map($binding, (array) $query->getParameters())),
                        ]
                        : ['sql' => (string) $query, 'bindings' => []];
                }
                $pending[] = ['name' => $name, 'statements' => $statements];
            }
        }
    }

    $emit(['driver' => $driver, 'pending' => $pending, 'tableMissing' => $tableMissing, 'error' => null]);
} catch (Throwable $error) {
    $message = strtok($error->getMessage(), "\n");
    $failed(get_class($error) . ': ' . ($message === false ? '' : substr($message, 0, 500)));
}
exit(0);
