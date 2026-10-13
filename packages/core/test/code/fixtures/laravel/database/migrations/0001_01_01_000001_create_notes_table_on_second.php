<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

// The `second` connection's table. migrate:fresh only wipes the default connection, so up() starts clean itself.
return new class extends Migration
{
    protected $connection = 'second';

    public function up(): void
    {
        Schema::connection('second')->dropIfExists('notes');
        Schema::connection('second')->create('notes', function (Blueprint $table) {
            $table->id();
            $table->string('body');
        });
    }

    public function down(): void
    {
        Schema::connection('second')->dropIfExists('notes');
    }
};
