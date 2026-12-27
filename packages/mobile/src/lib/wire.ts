import {
	createPlugin,
	fromCrossJSON,
	type SerovalNode,
	toJSONAsync,
} from "seroval";

/**
 * The server functions' encoding: seroval's JSON form, by the same library
 * the web app ships. A thrown error comes back as the router's error plugin,
 * inside an HTTP 200.
 */
const RouterError = createPlugin<Error, { message: SerovalNode }>({
	tag: "$TSR/Error",
	test: (value) => value instanceof Error,
	parse: {
		sync: (value, ctx) => ({ message: ctx.parse(value.message) }),
		async: async (value, ctx) => ({ message: await ctx.parse(value.message) }),
		stream: (value, ctx) => ({ message: ctx.parse(value.message) }),
	},
	serialize: (node, ctx) => `new Error(${ctx.serialize(node.message)})`,
	deserialize: (node, ctx) =>
		new Error(ctx.deserialize(node.message) as string),
});

const plugins = [RouterError];

/** `{data}` as the request payload a server function reads. */
export async function encodeCall(data: unknown) {
	return JSON.stringify(await toJSONAsync({ data }, { plugins }));
}

/**
 * The function's result; its thrown error is thrown here. Answers are written
 * in seroval's cross form, unlike requests, which are its plain JSON form.
 */
export function decodeAnswer(text: string): unknown {
	const answer = fromCrossJSON<
		{ result?: unknown; error?: unknown } | Error | undefined
	>(JSON.parse(text), { refs: new Map(), plugins });
	// A failure before the function ran is the whole answer.
	const error = answer instanceof Error ? answer : answer?.error;
	if (error)
		throw error instanceof Error
			? error
			: new Error(
					(error as { message?: string }).message ?? "Something went wrong.",
				);
	return (answer as { result?: unknown } | undefined)?.result;
}

/**
 * What a refused request said: a JSON body's `error` or `message`, or a
 * plain sentence. Null for a proxy's page, or nothing worth showing.
 */
export function refusalText(text: string): string | null {
	try {
		const body = JSON.parse(text) as { error?: unknown; message?: unknown };
		const said = body?.error ?? body?.message;
		return typeof said === "string" && said ? said : null;
	} catch {
		const said = text.trim();
		return said && said.length <= 300 && !said.startsWith("<") ? said : null;
	}
}

/** The session cookie in a `Set-Cookie` header (several may be joined with commas). */
export function sessionCookieFrom(header: string | null): string | null {
	const match =
		/(?:^|[,;\s])((?:__Secure-)?better-auth\.session_token)=([^;,\s]+)/.exec(
			header ?? "",
		);
	return match ? `${match[1]}=${match[2]}` : null;
}

/** Why the server did not take an Apple sign-in, for the person to read. */
export function appleRefusal(text: string): string {
	return refusalText(text) === "account not linked"
		? "That email already has an account. Sign in the way you did before."
		: "Apple sign-in did not finish. Try again.";
}
