<?php

// The capture hook's start (capture and snapshot design §4.3, WP 13.20c), once prepend.php has let the request through.
// It hooks only Laravel 10 or later, run from its own folder (PHP's built-in server runs server.php from the app's
// public/, so the app is the folder above). Laravel keeps its package manifest and its compiled services manifest in
// bootstrap/cache/; the hook moves both into the site's capture folder, beside the spool (APP_PACKAGES_CACHE and
// APP_SERVICES_CACHE, read the same way by Laravel 10, 11 and 12), so nothing is written in the project. The package
// manifest is built with the app's own PackageManifest, so discovery and `dont-discover` work as Laravel's do, with
// {brand}'s provider added, and written to a temporary file renamed into place. Any failure leaves the request to run
// as it would have without the hook.

namespace SuiteCapture;

final class Hook
{
    public static function start(string $spool, bool $shared): void
    {
        try {
            $base = \dirname((string) \getcwd());
            if (!\is_file($base . '/artisan') || !self::laravel($base)) {
                return;
            }
            $state = \dirname($spool);
            $packages = self::cachePath($base, $state . \DIRECTORY_SEPARATOR . 'packages.php');
            $services = self::cachePath($base, $state . \DIRECTORY_SEPARATOR . 'services.php');
            if ($packages === null || $services === null || !self::manifest($base, $state)) {
                return;
            }
            // Laravel's Env reads $_SERVER first. putenv() would reach the processes the app starts too.
            foreach (['APP_PACKAGES_CACHE' => $packages, 'APP_SERVICES_CACHE' => $services] as $key => $value) {
                $_SERVER[$key] = $value;
                $_ENV[$key] = $value;
            }
            require_once __DIR__ . '/query-facts.php';
            Recorder::start($base, $spool, $shared);
        } catch (\Throwable) {
            // Without the hook, the request runs as it would have.
        }
    }

    /** Whether the app is Laravel 10 or later, by Composer's own record of what is installed. */
    private static function laravel(string $base): bool
    {
        $autoload = $base . '/vendor/autoload.php';
        if (!\is_file($autoload) || !\is_file($base . '/vendor/composer/installed.json')) {
            return false;
        }
        // public/index.php requires it again: Composer then hands back the same loader.
        require_once $autoload;
        if (!\class_exists(\Composer\InstalledVersions::class) || !\Composer\InstalledVersions::isInstalled('laravel/framework')) {
            return false;
        }
        $version = (string) \Composer\InstalledVersions::getVersion('laravel/framework');
        return \preg_match('/^(\d+)\./', $version, $major) === 1 && (int) $major[1] >= 10;
    }

    /**
     * The value Laravel's normalizeCachePath reads as `$path`: an absolute path, or, on Windows, where only a path
     * starting with a slash counts as absolute, the path relative to the app on the same drive (null across drives).
     */
    private static function cachePath(string $base, string $path): ?string
    {
        if (\DIRECTORY_SEPARATOR === '/' || \str_starts_with($path, '/') || \str_starts_with($path, '\\')) {
            return $path;
        }
        $from = \explode('/', \rtrim(\str_replace('\\', '/', $base), '/'));
        $to = \explode('/', \str_replace('\\', '/', $path));
        if (\strcasecmp($from[0], $to[0]) !== 0) {
            return null;
        }
        $same = 0;
        while ($same < \count($from) && $same < \count($to) && \strcasecmp($from[$same], $to[$same]) === 0) {
            $same++;
        }
        return \str_repeat('..\\', \count($from) - $same) . \implode('\\', \array_slice($to, $same));
    }

    /** The package manifest in `$state`, built again when composer.json or what is installed is newer. */
    private static function manifest(string $base, string $state): bool
    {
        $target = $state . \DIRECTORY_SEPARATOR . 'packages.php';
        $built = \is_file($target) ? (int) \filemtime($target) : 0;
        $sources = [$base . '/vendor/composer/installed.json', $base . '/composer.json'];
        if ($built > 0 && \max(\array_map(static fn (string $file): int => \is_file($file) ? (int) \filemtime($file) : 0, $sources)) <= $built) {
            return true;
        }
        if (!\is_dir($state) && !@\mkdir($state, 0700, true) && !\is_dir($state)) {
            return false;
        }
        $temporary = $state . \DIRECTORY_SEPARATOR . 'packages-' . \bin2hex(\random_bytes(6)) . '.php';
        try {
            (new \Illuminate\Foundation\PackageManifest(new \Illuminate\Filesystem\Filesystem(), $base, $temporary))->build();
            $manifest = (static fn (string $file): mixed => require $file)($temporary);
            if (!\is_array($manifest)) {
                return false;
            }
            $manifest['suite/capture'] = ['providers' => [CaptureServiceProvider::class]];
            if (\file_put_contents($temporary, '<?php return ' . \var_export($manifest, true) . ';' . \PHP_EOL) === false) {
                return false;
            }
            @\chmod($temporary, 0600);
            return \rename($temporary, $target);
        } finally {
            if (\is_file($temporary)) {
                @\unlink($temporary);
            }
        }
    }
}
