# Several Servers

An environment can deploy to more than one server, such as two web servers behind a load balancer. {brand} prepares the release on every one, shows one plan, and switches them all together once you approve it, so they never serve different releases for longer than the switch takes.

## Link the Servers

Link each [Server](../guide/servers.md) to the environment in the [Projects overview](../guide/projects.md#links), as for one (see [Link a Server](./targets.md#link-a-server)). Every Server linked to the environment deploys the same release, to the same path.

One of them runs the migrations: the first by name, unless the recipe says which. To say which, or to make sure everyone on the team links the same ones, list them in the project file under `servers`, by the host each Server is saved with. In the [Recipe tab](./recipe.md#the-recipe-tab), it's **Servers** under **Servers, site, workers and cron**: one host per line, with `migrate` after the one that runs migrations.

```json
"production": {
  "path": "/var/www/shop",
  "servers": [{ "host": "web-1.example.com", "migrate": true }, { "host": "web-2.example.com" }]
}
```

With a list, the Servers linked must be exactly the ones it names, compared without case. Otherwise the target says **The recipe lists a Server for production that isn't linked to it.** or **A Server linked to production isn't in the recipe's list of Servers.**, and doesn't deploy.

## Deploy

A [deploy](./deploying.md) to several Servers runs the same steps on each, with one plan and one approval:

1. **Prepare** runs on every Server at once, each with its own [lock](./deploying.md#locks). If one fails, or you cancel, every prepared release is removed, and nothing live changed. If they fetched different commits, because someone pushed meanwhile, the deploy stops before you're asked anything.
2. **The plan** shows the commits and the migrations, from the Server that runs them, and each Server's new release.
3. Once you approve it, the migrations run on that one Server, then **Before switch** on all of them.
4. **The switch** starts on every Server at once, only when every one has finished **Before switch**. A slow Server holds the others back, at **At the barrier**, until it's ready: the run says **Waiting for web-2 to finish before the switch**.
5. **After switch**, the health check and the rest run on each.

<DocsScreenshot name="deploy-several" alt="A deploy to shop · Fleet running on web-1 and web-2: Servers with web-1, which migrates, Before switch and web-2 At the barrier, and Waiting for web-1 to finish before the switch" caption="A deploy on several Servers" light-only />

The run's **Servers** list shows each one's state: **Waiting**, **Preparing**, **Prepared**, **Before switch**, **At the barrier**, **Switching**, **Succeeded**, **Failed**, **Cancelled**, or **Switched back** when its health check failed.

If a Server fails before the switch, no Server switches. Migrations that already ran stay.

If one fails after the switch, the others stay on the new release: **web-1 stayed live on this release. Roll back all puts every Server back on the release before this deploy.** **Roll back all** is one rollback of every Server, with one plan and one approval.

The deploy runs on the servers. If {brand} loses contact once every Server has finished **Before switch**, the switch goes ahead when it's back: that was approved, and stopping halfway is worse.

## Releases, checks and the .env

Each Server keeps its own releases, lock, history and `.env`. **Checks** and **Releases** show the Server that runs the migrations; the [Environment tab](./environment.md) has **Server**, to pick one. Rolling back to a deploy puts each Server back on its own release from that deploy.
