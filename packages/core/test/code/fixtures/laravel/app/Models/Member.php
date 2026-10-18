<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

// The users table with a hidden attribute, for the loader's `hidden` facts (query-lens design §6.7).
class Member extends Model
{
    protected $table = 'users';

    protected $guarded = [];

    protected $hidden = ['email'];
}
