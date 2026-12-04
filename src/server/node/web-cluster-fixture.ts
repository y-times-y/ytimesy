// Run by web-cluster.test.ts under `node --import tsx`: the same entry is the
// primary (startWebCluster) and each worker (a stub app on the origin's own
// HTTP server), the way .output/server/index.mjs is both.
import cluster from "node:cluster";
import { createInterface } from "node:readline";
import { createOriginHttpServer } from "./http-server";
import { listenForHubWakes, startWebCluster } from "./web-cluster";

const say = (value: Record<string, unknown>) =>
	console.log(JSON.stringify(value));
const port = Number(process.env.FIXTURE_PORT);

if (cluster.isPrimary) {
	const workers = startWebCluster({
		workers: Number(process.env.FIXTURE_WORKERS ?? 3),
		backoffMs: [50],
		killAfterMs: 5_000,
		log: (message, detail) => say({ log: message, ...detail }),
	});
	createInterface({ input: process.stdin }).on("line", (line) => {
		const [command, arg] = line.trim().split(" ");
		if (command === "pids") say({ pids: workers.pids() });
		if (command === "wake" && arg)
			workers.broadcast({ type: "ytimesy:user-hub-wake", userId: arg });
	});
	process.on("SIGTERM", () => {
		void workers.drain().then(() => {
			say({ drained: true });
			process.exit(0);
		});
	});
	say({ primary: process.pid });
} else {
	const wakes: string[] = [];
	listenForHubWakes((userId) => wakes.push(userId));
	const http = createOriginHttpServer({
		app: {
			fetch: async (request) => {
				const url = new URL(request.url);
				const wait = Number(url.searchParams.get("ms") ?? 0);
				if (wait) await new Promise((r) => setTimeout(r, wait));
				return Response.json({
					pid: process.pid,
					slot: process.env.YTIMESY_WEB_WORKER,
					wakes,
				});
			},
			upgrade: async () => ({
				kind: "reject",
				response: new Response(null, { status: 404 }),
			}),
		},
	});
	await http.listen(port, "127.0.0.1");
	process.on("SIGTERM", () => {
		void http.close(3_000).then(() => process.exit(0));
	});
}
