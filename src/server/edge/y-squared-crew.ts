import { DurableObject } from "cloudflare:workers";
import type { EdgeExecutorEnvironment } from "./environment";

/**
 * Empty shell. The Super agent's crew (a row per thread, the debounced wake,
 * schedules) was one instance of this class per project, billed for wall time
 * (2,100 to 2,800 GB-s a day for one user). Its state is Postgres tables now
 * and its code is plain Worker code: see y-squared-crew-service.ts and
 * y-squared-crew-pg.ts. The class and its binding stay because deleting a
 * Durable Object class needs a migration the infra guard refuses. An alarm an
 * older version left set only clears the instance's storage.
 */
export class YSquaredCrew extends DurableObject<EdgeExecutorEnvironment> {
	async alarm() {
		await this.ctx.storage.deleteAll();
	}
}
