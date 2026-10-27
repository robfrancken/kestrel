<?php

// {brand}'s Laravel provider (capture and snapshot design §4.3, WP 13.20c), added only to the package manifest the hook
// builds under <dataDir>: the app's own manifests and code don't name it. It listens to the events Laravel 10, 11 and
// 12 all dispatch, and adds a reportable callback that records and returns nothing, so the handler reports as it would
// have. The record is written when the app terminates, or at shutdown.

namespace SuiteCapture;

final class CaptureServiceProvider extends \Illuminate\Support\ServiceProvider
{
    public function boot(): void
    {
        if (!Recorder::started()) {
            return;
        }
        try {
            $events = $this->app['events'];
            $events->listen(\Illuminate\Database\Events\QueryExecuted::class, static fn (object $event) => Recorder::query($event));
            $events->listen(\Illuminate\Log\Events\MessageLogged::class, static fn (object $event) => Recorder::log($event));
            $events->listen(\Illuminate\Mail\Events\MessageSent::class, static fn (object $event) => Recorder::mail($event));
            $events->listen(\Illuminate\Queue\Events\JobQueued::class, static fn (object $event) => Recorder::job($event));
            $events->listen(\Illuminate\Foundation\Http\Events\RequestHandled::class, static fn (object $event) => Recorder::handled($event));
            $handler = $this->app->make(\Illuminate\Contracts\Debug\ExceptionHandler::class);
            if (\method_exists($handler, 'reportable')) {
                $handler->reportable(static function (\Throwable $e): void {
                    Recorder::exception($e);
                });
            }
            $this->app->terminating(static fn () => Recorder::finish());
            Recorder::booted();
        } catch (\Throwable) {
            // Without its listeners the request runs, and records nothing.
        }
    }
}
