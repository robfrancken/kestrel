<?php

namespace Database\Seeders;

use App\Models\User;
use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;

class DatabaseSeeder extends Seeder
{
    public function run(): void
    {
        $ada = User::create(['name' => 'Ada', 'email' => 'ada@example.test', 'status' => 'active']);
        $grace = User::create(['name' => 'Grace', 'email' => 'grace@example.test', 'status' => 'active']);
        User::create(['name' => 'Linus', 'email' => 'linus@example.test', 'status' => 'banned']);

        $ada->posts()->create(['title' => 'Notes on the engine', 'published_at' => '2026-01-02 03:04:05']);
        $ada->posts()->create(['title' => 'Bernoulli numbers', 'published_at' => null]);
        $ada->posts()->create(['title' => 'Poetical science', 'published_at' => '2026-02-03 04:05:06']);
        $grace->posts()->create(['title' => 'The first bug', 'published_at' => '2026-03-04 05:06:07']);
        $grace->posts()->create(['title' => 'Compilers', 'published_at' => null]);

        DB::connection('second')->table('notes')->insert([['body' => 'one'], ['body' => 'two']]);
    }
}
