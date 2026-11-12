# Query parameters

A query can use placeholders in place of values, such as `WHERE id = :id`. When you run it, {brand} asks for each value, and sends the values to the database separately from the SQL, so they are never pasted into it.

## Write a placeholder

{brand} reads these styles, each where the database understands it:

| Style               | Example                   |
| ------------------- | ------------------------- |
| A name              | `:id`, and `@id` or `$id` |
| A number            | `$1`, `$2`                |
| A question mark     | `?`, `?1`                 |
| A template variable | `${id}`                   |

Turn off a style you don't want, such as `?` in JSON operators, in **Settings → Query parameters**.

## Fill in the values

Run the query as usual. **Parameter values** opens with one line for each placeholder. Type the value, choose its type if **Auto** guesses wrong (**Text**, **Number**, **Boolean** or **JSON**), or switch on **NULL**, then press **Run**.

<DocsScreenshot name="query-parameters" alt="The Parameter values dialog for a query on orders, with status set to paid and min_total set to 500 as a Number" caption="Parameter values" light-only />

{brand} remembers the values for that tab and connection, and fills them in next time, also when you run the statement again from [history](./history.md). A value whose name looks like a secret, such as `:password`, is kept only until you quit.

## Limits

- A query can have at most 200 parameters.
- A few drivers can't send values separately. Then {brand} writes them into the statement, and the result says so.
- The [visual plan](./query-plans.md) can't take parameters yet. **Explain as text** asks for their values.
