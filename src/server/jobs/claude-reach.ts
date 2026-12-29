import net from "node:net";
import tls from "node:tls";

/**
 * Whether this computer reaches Claude, measured while Claude Code waits for
 * an answer. Claude Code itself says nothing until a request has failed (45 s
 * and more), and a long wait alone proves nothing: a full chat takes that long
 * to read. So a connection is opened, nothing is sent over it, and only a
 * connection that fails twice counts.
 */
export type ReachProbe = () => Promise<boolean>;

const CONNECT_MS = 5_000;

export function connects(address: string, timeoutMs = CONNECT_MS) {
	const url = new URL(address);
	const secure = url.protocol === "https:";
	const port = Number(url.port) || (secure ? 443 : 80);
	return new Promise<boolean>((resolve) => {
		const socket = secure
			? tls.connect({
					host: url.hostname,
					port,
					...(net.isIP(url.hostname) ? {} : { servername: url.hostname }),
				})
			: net.connect({ host: url.hostname, port });
		const done = (reached: boolean) => {
			clearTimeout(timer);
			socket.destroy();
			resolve(reached);
		};
		const timer = setTimeout(done, timeoutMs, false);
		socket.once(secure ? "secureConnect" : "connect", () => done(true));
		socket.on("error", () => done(false));
	});
}

/** Settings that send Claude Code's requests somewhere else than straight to Anthropic. */
const OTHER_ROADS = [
	"ANTHROPIC_BASE_URL",
	"HTTPS_PROXY",
	"https_proxy",
	"HTTP_PROXY",
	"http_proxy",
	"ALL_PROXY",
	"all_proxy",
	"CLAUDE_CODE_USE_BEDROCK",
	"CLAUDE_CODE_USE_VERTEX",
	"CLAUDE_CODE_USE_FOUNDRY",
];

/** The probe for this environment; null where Claude Code's own road is not known. */
export function claudeReachProbe(env: NodeJS.ProcessEnv): ReachProbe | null {
	// A journey's own address.
	const dev = env.YTIMESY_DEV_CLAUDE_REACH;
	if (dev) return () => connects(dev);
	// A stand-in for the CLI does not talk to Anthropic.
	if (env.YTIMESY_CLAUDE_BIN || OTHER_ROADS.some((name) => env[name]))
		return null;
	return () => connects("https://api.anthropic.com");
}

/** Reached at least once since the app started: on a network that never lets it through, a failure says nothing. */
let reachedBefore = false;

export function watchReach(input: {
	readonly probe: ReachProbe | null;
	/** Claude Code waits for the model and has printed nothing since `heardAt`. */
	readonly waiting: () => boolean;
	readonly heardAt: () => number;
	readonly changed: (gone: boolean) => void;
	readonly quietMs?: number;
}) {
	const { probe } = input;
	const quietMs = input.quietMs ?? 10_000;
	let busy = false;
	let failures = 0;
	let nextAt = 0;
	const ask = async () => {
		if (!probe || busy) return;
		busy = true;
		const reached = await probe().catch(() => false);
		busy = false;
		if (reached) reachedBefore = true;
		failures = reached ? 0 : failures + 1;
		// Soon again while it looks gone; rarely while all is well.
		nextAt = Date.now() + (reached ? quietMs : quietMs / 5);
		if (reached || (failures >= 2 && reachedBefore)) input.changed(!reached);
	};
	if (!reachedBefore) void ask();
	return {
		/** Called about once a second while the turn runs. */
		tick() {
			if (!input.waiting()) {
				failures = 0;
				return;
			}
			const now = Date.now();
			if (now - input.heardAt() < quietMs || now < nextAt) return;
			void ask();
		},
	};
}
