<?php

// The deploy tests' web server (test/env/php-app, deploy applet design §5): PHP's built-in server on 127.0.0.1:8080,
// started by entrypoint.sh. http://<test id>.deploy.test:8080/<file> serves /srv/deploy/<test id>/current/public/<file>,
// so each test's health check reaches its own live release. With no release it answers 503; a missing file is 404.

$host = strtolower(explode(':', $_SERVER['HTTP_HOST'] ?? '')[0]);
if (preg_match('/^([a-z0-9-]+)\.deploy\.test$/', $host, $match) !== 1) {
    http_response_code(404);
    return true;
}
$root = realpath("/srv/deploy/{$match[1]}/current/public");
if ($root === false) {
    http_response_code(503);
    echo "No release is live.\n";
    return true;
}
$file = realpath($root . (parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/'));
if ($file === false || !str_starts_with($file, $root . '/') || !is_file($file)) {
    http_response_code(404);
    return true;
}
header('Content-Type: text/plain');
readfile($file);
return true;
