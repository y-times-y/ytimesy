import { APPLE_APP_BUNDLE_ID } from "#/domain/apple-sign-in";
import { type AppleKey, appleToken } from "../auth/apple-sign-in";

/**
 * Updates a box on an iPhone's Lock Screen (a Live Activity) through Apple's
 * push service. Expo's service, which carries our notifications, does not
 * carry these.
 */
const HOST = "https://api.push.apple.com";
const TIMEOUT_MS = 5_000;
/** Apple refuses a token older than an hour, and a new one every moment. */
const TOKEN_FOR_MS = 40 * 60_000;

export function applePushKey(
	env: Readonly<Record<string, string | undefined>> = process.env,
): AppleKey | null {
	const {
		APPLE_TEAM_ID: teamId,
		APPLE_PUSH_KEY_ID: keyId,
		APPLE_PUSH_PRIVATE_KEY: privateKey,
	} = env;
	return teamId && keyId && privateKey ? { teamId, keyId, privateKey } : null;
}

let signed: { keyId: string; token: Promise<string>; until: number } | null =
	null;
function providerToken(key: AppleKey) {
	if (!signed || signed.keyId !== key.keyId || signed.until < Date.now())
		signed = {
			keyId: key.keyId,
			token: appleToken(key, {}),
			until: Date.now() + TOKEN_FOR_MS,
		};
	return signed.token;
}

type Answer = { readonly status: number; readonly text: string };
type Post = (
	path: string,
	headers: Record<string, string>,
	body: string,
) => Promise<Answer>;

/** Apple speaks only HTTP/2. A Worker's fetch does by itself; Node's does not. */
const post: Post = async (path, headers, body) => {
	if (
		typeof navigator !== "undefined" &&
		navigator.userAgent === "Cloudflare-Workers"
	) {
		const response = await fetch(`${HOST}${path}`, {
			method: "POST",
			headers,
			body,
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		return { status: response.status, text: await response.text() };
	}
	const { connect } = await import("node:http2");
	return new Promise<Answer>((resolve, reject) => {
		const client = connect(HOST);
		const fail = (error: Error) => {
			client.destroy();
			reject(error);
		};
		client.on("error", fail);
		const request = client.request({
			...headers,
			":method": "POST",
			":path": path,
		});
		request.setTimeout(TIMEOUT_MS, () => fail(new Error("Apple is slow.")));
		request.on("error", fail);
		let status = 0;
		let text = "";
		request.setEncoding("utf8");
		request.on("response", (answer) => {
			status = Number(answer[":status"]);
		});
		request.on("data", (part: string) => {
			text += part;
		});
		request.on("end", () => {
			client.close();
			resolve({ status, text });
		});
		request.end(body);
	});
};

export type LiveBoxUpdate = {
	/** The name the app gave the box, and what it shows. */
	readonly name: string;
	readonly props: unknown;
	/** The work is over: the box leaves by itself at this time. */
	readonly leavesAt?: number;
};

/** False when that box is gone from the phone. */
export async function updateLiveBox(
	key: AppleKey,
	token: string,
	{ name, props, leavesAt }: LiveBoxUpdate,
	send: Post = post,
) {
	const seconds = (at: number) => Math.floor(at / 1000);
	const { status, text } = await send(
		`/3/device/${token}`,
		{
			authorization: `bearer ${await providerToken(key)}`,
			"apns-push-type": "liveactivity",
			"apns-topic": `${APPLE_APP_BUNDLE_ID}.push-type.liveactivity`,
			"apns-priority": "10",
		},
		JSON.stringify({
			aps: {
				timestamp: seconds(Date.now()),
				event: leavesAt ? "end" : "update",
				"content-state": { name, props: JSON.stringify(props) },
				...(leavesAt && { "dismissal-date": seconds(leavesAt) }),
			},
		}),
	);
	if (status === 200) return true;
	if (
		status === 410 ||
		/"(BadDeviceToken|Unregistered|ExpiredToken)"/.test(text)
	)
		return false;
	throw new Error(`Apple answered ${status}: ${text.slice(0, 200)}`);
}
