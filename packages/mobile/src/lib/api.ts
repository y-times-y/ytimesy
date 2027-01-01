import * as Crypto from "expo-crypto";
import { Platform } from "react-native";
import {
	SERVER_FUNCTIONS,
	type ServerFunction,
	serverFunctionSource,
} from "#/domain/mobile-server-functions";
import { APP_VERSION, BASE_URL } from "./config";
import {
	decodeAnswer,
	encodeCall,
	refusalText,
	sessionCookieFrom,
} from "./wire";

export type ApiErrorKind = "signed-out" | "offline" | "server";

export class ApiError extends Error {
	constructor(
		readonly kind: ApiErrorKind,
		message: string,
		/** The HTTP status of a refusal, where a screen acts on it. */
		readonly status?: number,
	) {
		super(message);
	}
}

const REQUEST_TIMEOUT_MS = 60_000;
/** Some of these start a sleeping machine before they answer. */
const SLOW_TIMEOUT_MS = 180_000;
const SLOW: ReadonlySet<keyof typeof SERVER_FUNCTIONS> = new Set([
	"send",
	"wakeMachine",
	"openPreview",
	"sharePreview",
	"push",
	"startIssueChat",
]);
/** The server stops turns and removes every file of the account first. */
const DELETION_TIMEOUT_MS = 300_000;

/** `name=value` of the server's session cookie. */
let session: string | null = null;
let onSessionChange: (session: string | null) => void = () => undefined;

export function setSession(next: string | null) {
	session = next;
}

/** Called when the server renews the session or ends it. */
export function watchSession(listener: (session: string | null) => void) {
	onSessionChange = listener;
}

/**
 * Every request carries the server's own origin (its CSRF checks compare it)
 * and the session by hand: it lives in the keychain, not in a cookie jar.
 */
export function requestHeaders(): Record<string, string> {
	return {
		Origin: BASE_URL,
		// A computer names the device by this when it asks to show its threads.
		"User-Agent": `ytimesy-mobile/${APP_VERSION} (${Platform.OS === "ios" ? "iPhone" : "Android"})`,
		...(session ? { Cookie: session } : {}),
	};
}

function sessionEnded(): never {
	if (session) {
		session = null;
		onSessionChange(null);
	}
	throw new ApiError("signed-out", "Sign in again to continue.");
}

async function request(
	path: string,
	init: RequestInit = {},
	patience = REQUEST_TIMEOUT_MS,
) {
	const sentWith = session;
	const abort = new AbortController();
	let late = false;
	const timeout = setTimeout(() => {
		late = true;
		abort.abort();
	}, patience);
	let response: Response;
	try {
		response = await fetch(`${BASE_URL}${path}`, {
			...init,
			credentials: "omit",
			signal: abort.signal,
			headers: {
				Accept: "application/json",
				...requestHeaders(),
				...(init.headers as Record<string, string>),
			},
		});
	} catch {
		throw new ApiError(
			"offline",
			late
				? "This is taking longer than usual. Try again in a moment."
				: "No connection. Check your network and try again.",
		);
	} finally {
		clearTimeout(timeout);
	}
	// An answer to a session since replaced says nothing about the current one.
	if (sentWith === session) {
		if (response.status === 401) sessionEnded();
		const renewed = sessionCookieFrom(response.headers.get("set-cookie"));
		if (session && renewed && renewed !== session) {
			session = renewed;
			onSessionChange(renewed);
		}
	}
	return response;
}

const answered = (status: number) =>
	new ApiError("server", `The server answered ${status}.`, status);

async function readJson<T>(response: Response): Promise<T> {
	const text = await response.text();
	if (!response.ok) {
		const said = refusalText(text);
		throw said
			? new ApiError("server", said, response.status)
			: answered(response.status);
	}
	try {
		return JSON.parse(text) as T;
	} catch {
		// A sign-in page of the network's own, for one.
		throw new ApiError("server", "The server's answer could not be read.");
	}
}

export async function getJson<T>(
	path: string,
	query: Record<string, string | number> = {},
) {
	const search = new URLSearchParams(
		Object.entries(query).map(([name, value]) => [name, String(value)]),
	).toString();
	return readJson<T>(await request(search ? `${path}?${search}` : path));
}

export const postJson = <T>(path: string, body: unknown) =>
	sendJson<T>("POST", path, body);

export const putJson = <T>(path: string, body: unknown) =>
	sendJson<T>("PUT", path, body);

async function sendJson<T>(
	method: "POST" | "PUT",
	path: string,
	body: unknown,
) {
	return readJson<T>(
		await request(path, {
			method,
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}

/** The first question to a computer waits there for a person to allow it. */
const COMPUTER_TIMEOUT_MS = 90_000;

/** An answer relayed from a computer, line by line; a refusal has a code. */
export async function postLines(
	path: string,
	body: unknown,
	refused: (code: string) => Error,
) {
	const response = await request(
		path,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		},
		COMPUTER_TIMEOUT_MS,
	);
	const text = await response.text();
	if (response.ok) return text;
	let code: unknown;
	try {
		code = (JSON.parse(text) as { error?: unknown }).error;
	} catch {
		// Not the server's own words.
	}
	throw typeof code === "string" ? refused(code) : answered(response.status);
}

/** Deletes the signed-in account; `confirmation` is what the person typed. */
export async function deleteAccountCall(confirmation: string) {
	await readJson(
		await request(
			"/api/account",
			{
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ confirmation }),
			},
			DELETION_TIMEOUT_MS,
		),
	);
}

const ids = new Map<string, Promise<string>>();

function functionId(fn: ServerFunction) {
	const source = serverFunctionSource(fn);
	let id = ids.get(source);
	if (!id) {
		id = Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, source);
		ids.set(source, id);
	}
	return id;
}

/** Calls one of the web app's server functions. */
export async function call<T>(
	name: keyof typeof SERVER_FUNCTIONS,
	data: unknown,
): Promise<T> {
	const fn: ServerFunction = SERVER_FUNCTIONS[name];
	const [id, payload] = await Promise.all([functionId(fn), encodeCall(data)]);
	const path = `/_serverFn/${id}`;
	const headers = { "x-tsr-serverFn": "true" };
	const patience = SLOW.has(name) ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
	const response =
		fn.method === "GET"
			? await request(
					`${path}?payload=${encodeURIComponent(payload)}`,
					{ headers },
					patience,
				)
			: await request(
					path,
					{
						method: "POST",
						headers: { ...headers, "Content-Type": "application/json" },
						body: payload,
					},
					patience,
				);
	const text = await response.text();
	if (response.headers.get("x-tss-raw"))
		throw text.trim()
			? new ApiError("server", text.trim(), response.status)
			: answered(response.status);
	if (response.status === 404)
		throw new ApiError(
			"server",
			"This version of the app is out of date. Update it to continue.",
		);
	if (!response.headers.get("x-tss-serialized")) {
		if (!response.ok) throw answered(response.status);
		return JSON.parse(text) as T;
	}
	try {
		return decodeAnswer(text) as T;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message === "Sign in required") sessionEnded();
		throw new ApiError("server", message);
	}
}

export function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : "Something went wrong.";
}
