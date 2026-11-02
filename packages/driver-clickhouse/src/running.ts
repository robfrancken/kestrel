import type { ChClient } from './client';
import type { Stop } from './errors';

// One statement in flight (WP 5.5 plan §2.9): its own query id and abort controller. Stopping it (cancel or the
// statement timeout) aborts the request, which stops a read on the server, because every read carries `readonly = 2`
// (`cancel_http_readonly_queries_on_client_close`), and sends KILL QUERY by the statement's id, which a write needs.
// The kill is given up after `killTimeoutMs`: when it reports no such query, or doesn't answer, the read has stopped
// anyway, and a write on another replica of a load-balanced service keeps running (§11).

export class Running {
  readonly queryId: string = crypto.randomUUID();
  readonly controller = new AbortController();
  /** Settles with the reason once the statement is stopped. */
  readonly stopped: Promise<Stop>;
  private why: Stop | null = null;
  private killing: Promise<void> | null = null;
  private settle!: (why: Stop) => void;

  constructor(
    private readonly client: ChClient,
    private readonly killTimeoutMs: number,
  ) {
    this.stopped = new Promise((resolve) => (this.settle = resolve));
  }

  get reason(): Stop | null {
    return this.why;
  }

  /** Aborts the request and kills the query; resolves once the kill has answered or been given up. */
  stop(why: Stop): Promise<void> {
    if (this.killing === null) {
      this.why = why;
      this.controller.abort();
      this.settle(why);
      this.killing = this.kill();
    }
    return this.killing;
  }

  private async kill(): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.killTimeoutMs);
    try {
      await this.client.kill(this.queryId, controller.signal);
    } catch {
      // No such query any more, or no answer in time: nothing to add (above).
    } finally {
      clearTimeout(timer);
    }
  }
}
