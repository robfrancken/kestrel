<?php

// server-lab's monitor app (test/env/README.md, "Lab server"), served by nginx on port 8080 as monitor.test: `/`
// answers 200, and `/fail` answers 500 after appending an exception to storage/logs/laravel.log in Laravel's format,
// as an app's unhandled exception would. Anything else is 404. Test-only.

declare(strict_types=1);

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
header('Content-Type: text/plain; charset=utf-8');

if ($path === '/') {
    echo "ok\n";
    exit;
}

if ($path === '/fail') {
    $message = 'The monitor test route failed on purpose';
    $at = '/srv/monitor-app/app/Http/Controllers/FailController.php:17';
    // Monolog's line format with Laravel's settings: the JSON context keeps its line breaks, and backslashes in class
    // names are escaped as JSON escapes them. The nowdoc keeps them as written.
    $trace = <<<'TRACE'
[stacktrace]
#0 /srv/monitor-app/vendor/laravel/framework/src/Illuminate/Routing/Controller.php(54): App\\Http\\Controllers\\FailController->show(Object(Illuminate\\Http\\Request))
#1 /srv/monitor-app/vendor/laravel/framework/src/Illuminate/Routing/ControllerDispatcher.php(43): Illuminate\\Routing\\Controller->callAction('show', Array)
#2 /srv/monitor-app/public/index.php(52): Illuminate\\Foundation\\Http\\Kernel->handle(Object(Illuminate\\Http\\Request))
#3 {main}
TRACE;
    $entry = sprintf(
        "[%s] production.ERROR: %s {\"exception\":\"[object] (RuntimeException(code: 0): %s at %s)\n%s\n\"} \n",
        gmdate('Y-m-d H:i:s'),
        $message,
        $message,
        $at,
        $trace,
    );
    // A log this creates stays writable by its group, www-data (the folder's), so the SSH user can append to it too.
    umask(0002);
    file_put_contents(__DIR__ . '/../storage/logs/laravel.log', $entry, FILE_APPEND | LOCK_EX);
    http_response_code(500);
    echo "Server Error\n";
    exit;
}

http_response_code(404);
echo "Not Found\n";
