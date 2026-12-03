import { USER_HUB_CHANNEL } from "../adapters/user-hub-store";

/** The part of a pg client the listener uses (a plain `pg.Client` fits). */
export type ListenClient = {
	connect(): Promise<unknown>;
	query(sql: string): Promise<unknown>;
	end(): Promise<void>;
	on(
		event: "notification",
		handler: (message: { channel: string; payload?: string }) => void,
	): unknown;
	on(event: "error" | "end", handler: (error?: Error) => void): unknown;
};

/**
 * Turns the hub's Postgres notifications into wakes (user-hub-wake.ts), so an
 * open tab hears a finished reply at once instead of at its next 3 s poll. One
 * dedicated connection per origin process (LISTEN needs a session, which the
 * session pooler gives; the pool's connections come and go). If it drops it
 * reconnects with growing pauses; the tabs' poll covers any gap.
 */
export function startUserHubListener(options: {
	connect: () => ListenClient;
	onWake: (userId: string) => void;
	/** Pauses before each reconnect attempt, the last one repeating. */
	retryMs?: readonly number[];
}) {
	const retryMs = options.retryMs ?? [1_000, 2_000, 5_000, 15_000, 30_000];
	let stopped = false;
	let client: ListenClient | undefined;
	let attempt = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;

	const retry = () => {
		if (stopped || timer) return;
		const pause = retryMs[Math.min(attempt, retryMs.length - 1)] ?? 1_000;
		attempt++;
		timer = setTimeout(() => {
			timer = undefined;
			void open();
		}, pause);
	};
	const drop = (error?: unknown) => {
		const dead = client;
		client = undefined;
		if (dead) void dead.end().catch(() => {});
		if (!stopped)
			console.warn("User hub listener lost its connection; reconnecting.", {
				message: error instanceof Error ? error.message.slice(0, 120) : "ended",
			});
		retry();
	};
	const open = async () => {
		if (stopped) return;
		const next = options.connect();
		client = next;
		next.on("error", (error) => {
			if (client === next) drop(error);
		});
		next.on("end", () => {
			if (client === next) drop();
		});
		next.on("notification", (message) => {
			if (message.channel === USER_HUB_CHANNEL && message.payload)
				options.onWake(message.payload);
		});
		try {
			await next.connect();
			await next.query(`LISTEN "${USER_HUB_CHANNEL}"`);
			attempt = 0;
		} catch (error) {
			if (client === next) drop(error);
		}
	};
	void open();

	return {
		async stop() {
			stopped = true;
			clearTimeout(timer);
			const current = client;
			client = undefined;
			await current?.end().catch(() => {});
		},
	};
}
