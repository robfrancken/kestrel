<?php

use Illuminate\Foundation\Application;
use Illuminate\Foundation\Configuration\Exceptions;
use Illuminate\Foundation\Configuration\Middleware;

// The loader tests make the boot fail by setting this variable (a run's code can't reach this file).
if (getenv('FIXTURE_BOOT_FAIL')) {
    throw new RuntimeException('The fixture was told to fail its boot');
}

return Application::configure(basePath: dirname(__DIR__))
    ->withMiddleware(function (Middleware $middleware): void {
        //
    })
    ->withExceptions(function (Exceptions $exceptions): void {
        //
    })->create();
