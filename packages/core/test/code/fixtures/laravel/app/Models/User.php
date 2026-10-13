<?php

namespace App\Models;

use App\Enums\Status;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;

class User extends Model
{
    protected $guarded = [];

    protected function casts(): array
    {
        return ['status' => Status::class];
    }

    public function posts(): HasMany
    {
        return $this->hasMany(Post::class);
    }
}
