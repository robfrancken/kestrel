<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;

// An app class whose method runs a query, for the loader's origin tests (query-lens design §3.6).
class Reports
{
    public static function activeUsers(): int
    {
        return DB::table('users')->where('status', 'active')->count();
    }
}
