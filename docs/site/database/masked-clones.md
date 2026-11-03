# Masked clones

A masked clone copies tables from another environment's database, such as staging, into a local one, with personal data and secrets replaced on the way. You get realistic data to develop against, without anyone's email address, password or token on your computer.

A clone starts from a hand-off that names two environments of a [Project](../guide/projects.md) and the tables to copy. The clone dialog opens in {applet.database}. Check the **Database on _connection_ to replace or create**, press **Preview** to plan the clone (press it again after changing the name), and nothing runs until you click **Replace _database_** or **Create _database_**.

## What can be cloned

- **Between two databases of one engine:** PostgreSQL to PostgreSQL, MySQL to MySQL, or MariaDB to MariaDB. Each environment needs one linked database connection.
- **From anywhere but production:** a source tagged Production, or linked to a production environment, is refused.
- **Into your computer only:** the target must be a connection tagged Local or Development, linked only to local environments. A server's own databases and {brand}'s own copies are never a target.
- **Always masked from elsewhere:** a clone from a source that isn't local always applies the masking below.

## What is masked {#what-is-masked}

The dialog's **Masked columns** table lists each column that is masked, how, and why:

1. **Secrets, always**, whatever the project file says: columns named for a password, a token (`remember_token`, `api_token`), a secret, a salt, a PIN, an OTP code, a Stripe key or `two_factor_…`, and other secret-looking names. They become NULL, or `[masked]`, or for a column that takes no text a constant of its type, such as 0. A clone never carries a usable hash.
2. **The project file's rules**, in its `database.masking` section, shared by the team:

   ```json
   "database": { "masking": {
     "tables": { "users": { "email": "email", "name": "name", "notes": "null" } },
     "columns": { "phone": "phone", "vat_number": "hash" },
     "keep": ["users.locale"]
   } }
   ```

   `tables` names a table's columns, `columns` a column of that name in any table, and `keep` turns off a column the names below would mask.

3. **Names**, as whole words of the column's name, camelCase too: `email`, `phone`, `mobile`, `first_name`, `last_name`, `full_name`, `username`, `user_name`, `login`, `name` (on tables of people, such as `users` or `customers`), `address`, `street`, `postcode`, `zip`, `city`, `birth`, `dob`, `ip`, `ip_address`, `iban`, `card`, `ssn`, `tax_id` and `passport`.
4. **Types:** PostgreSQL's `inet` and `cidr`; a `macaddr` becomes NULL.

| Function | Becomes                                                                       |
| -------- | ----------------------------------------------------------------------------- |
| `email`  | `user-<hash>@example.test`, the same for the same email, so joins still match |
| `name`   | `Person <hash>`                                                               |
| `phone`  | `+1 555 01` and two digits                                                    |
| `text`   | `[masked]`                                                                    |
| `hash`   | 16 hex digits of a salted SHA-256: equal values give equal results            |
| `date`   | the date moved by a number of days, the same for every row of the clone       |
| `ip`     | an address in `192.0.2.0/24`, the documentation range                         |
| `null`   | NULL (for a column that can't be NULL: `text`)                                |
| `keep`   | the value as it is                                                            |

The salt and the date shift are made for each clone, kept in memory only, and never shown or logged.

**A framework's session table** (Laravel's or Rails' `sessions`, Django's `django_session`) is emptied: every row in it is a secret.

### Check by hand

**Check by hand** lists columns to look at yourself:

- the text and JSON columns of masked tables that nothing masks, as free text can hold personal data no rule finds;
- columns whose names look personal but whose type no function fits, such as `email_verified` or `city_id`.

Add a rule for any that need one.

## How a clone runs

1. **A staging database** of {brand}'s own, `<target>__masking_<id>`, on the target's server. On MySQL and MariaDB, a marker table in it names the clone.
2. **The stream:** the source's `pg_dump`, `mysqldump` or `mariadb-dump` is piped straight into the target's client, with no file in between.
3. **Masking:** each table is masked in one `UPDATE`. Then each masked column is checked. If any value doesn't look masked, the clone stops and nothing is replaced.
4. **Only then is the target replaced.** On PostgreSQL the staging database is renamed to the target. On MySQL and MariaDB, the target is dropped and recreated, and the masked tables are moved into it.
5. **On a failure or cancel** before the target is touched, the staging database is dropped, after checking its name and marker. If something fails after the target is dropped, the masked copy is kept, and the error names it.

**A clone replaces the whole target database**, and {brand} asks you to type its name. Every statement is in the plan, and runs through the target's [safe mode](./safety.md). A clone that {brand} quit in the middle of is listed with **Left by an interrupted clone: unmasked data, remove it**. The next clone into that server removes it, as part of its own plan.

## What masking doesn't promise {#limits}

- **Data in JSON or free-text columns** that no rule names, binary columns, and tables left out of the clone aren't masked.
- **PostgreSQL clones copy only the tables.** Their enums, domains, extension types such as `citext`, trigger functions, and tables in other schemas aren't copied. A table that needs them fails to clone, and nothing is replaced. Triggers are added only after the rows are masked, so none fires while masking.
- **MySQL and MariaDB clones copy no triggers.** A table that has one can't be moved into the target.
- **`pg_dump` must have the fix for CVE-2025-8714** when the source isn't local: 17.6, 16.10, 15.14, 14.19, 13.22 or newer. An older one is refused before anything is written.
- **Deleted files aren't shredded.** Masking keeps unmasked data out of what {brand} keeps, not out of the disk's free space.

A masked clone is a development convenience, not anonymisation for compliance.
