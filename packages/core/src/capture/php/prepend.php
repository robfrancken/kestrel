<?php

// {brand}'s capture hook for Laravel (capture and snapshot design §4.3, WP 13.20c): the auto_prepend_file `sites` runs
// a site's PHP with while its capture is `full`. It returns at once, hooking nothing, unless SUITE_CAPTURE_DIR is set,
// the request is a web request to PHP's built-in server, and it isn't a share's visitor that nobody chose to record
// (§5.4): `X-Suite-Via` must be absent, or `share-recorded` exactly; any other value is skipped. Otherwise it loads {brand}'s classes from this folder only, and Hook decides the rest.
// Everything here is inside a static closure, so nothing lands in the app's global scope.

namespace SuiteCapture;

(static function (): void {
    if (\PHP_SAPI !== 'cli-server' || \PHP_VERSION_ID < 80100) {
        return;
    }
    $spool = \getenv('SUITE_CAPTURE_DIR');
    if (!\is_string($spool) || \preg_match('#^(?:/|[A-Za-z]:[\\\\/])#', $spool) !== 1) {
        return;
    }
    $via = $_SERVER['HTTP_X_SUITE_VIA'] ?? '';
    if ($via !== '' && $via !== 'share-recorded') {
        return;
    }
    \spl_autoload_register(static function (string $class): void {
        $prefix = __NAMESPACE__ . '\\';
        if (!\str_starts_with($class, $prefix)) {
            return;
        }
        $name = \substr($class, \strlen($prefix));
        if (\preg_match('/^[A-Za-z]+$/', $name) === 1 && \is_file($file = __DIR__ . '/' . $name . '.php')) {
            require $file;
        }
    });
    Hook::start($spool, $via === 'share-recorded');
})();
