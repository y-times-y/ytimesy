import { z } from "zod";
import { readBoundedRequestBody } from "../../domain/bounded-request-body";
import {
	type EnvironmentWorkflowRequest,
	environmentWorkflowRequest,
} from "../../domain/environment-workflow";
import { workflowTurnSchema } from "../../domain/model-workflow";
import {
	ORIGIN_SHIM_METHODS,
	SHIM_MAX_BODY_BYTES,
} from "../../domain/origin-shim";
import type { TurnBoxReplayGuard } from "../../domain/turn-box-grant";
import type { ArtifactsNamespace } from "../adapters/memory-repos";
import {
	ORIGIN_NONCE_HEADER,
	ORIGIN_SIGNATURE_HEADER,
	ORIGIN_SIGNATURE_SKEW_MS,
	ORIGIN_TIMESTAMP_HEADER,
	verifyOriginCall,
} from "../node/origin-signature";

/**
 * The Worker side of the Node web origin's Durable Object shim
 * (src/server/node/do-client.ts, docs/web-node-origin.md):
 *
 *   POST /do/v1/<class>/<id>/<method>   signed with x-ytimesy-origin-*
 *
 * `<class>` is a Durable Object class or a pseudo class. Each route has an
 * allow-list (below); anything else is 404. Answers 200 with the result as
 * JSON (`null` for none); every other status answers `{ error, code? }`.
 * Streaming is not supported: a method that returns a stream or a Response
 * (the chat's `fetch`) is not on the list.
 */
export const ORIGIN_DO_SHIM_PREFIX = "/do/v1/";
export const isOriginDoShimPath = (path: string) =>
	path.startsWith(ORIGIN_DO_SHIM_PREFIX);

const identity = z.object({
	userId: z.string().min(1).max(128),
	sessionId: z.string().min(1).max(128),
});

export type OriginDoShimBindings = {
	/** The chat's Durable Object by name (modelConversationName). */
	chat(name: string): {
		startTurn(
			scope: { userId: string; sessionId: string },
			turn: z.infer<typeof workflowTurnSchema>,
			options?: { degraded?: boolean },
		): Promise<unknown>;
		noteBoxTurn(input: never): Promise<unknown>;
		claudeRunnerPlacement(candidate: string): unknown;
	};
	/** The project environment's Durable Object by name. */
	environment(name: string): {
		start(request: EnvironmentWorkflowRequest): Promise<unknown>;
	};
	artifacts: ArtifactsNamespace | undefined;
	/** One auth or alert email through the Worker's send_email binding (the Node origin has none). */
	sendEmail(message: {
		to: string;
		subject: string;
		text: string;
		html: string;
	}): Promise<void>;
	/** The Worker's scheduled work for one minute (everything that needs bindings). */
	tick(input: { minute: number; scheduledTime: number }): Promise<void>;
};

type Route = {
	/** The only id this method accepts (a pseudo class's fixed name). */
	fixedId?: string;
	input: z.ZodType;
	run(
		bindings: OriginDoShimBindings,
		id: string,
		input: never,
	): Promise<unknown> | unknown;
};

const repoName = z.string().min(1).max(200);
const blobToJson = async (blob: Blob | null) =>
	blob
		? {
				base64: Buffer.from(await blob.arrayBuffer()).toString("base64"),
				type: blob.type,
			}
		: null;

const withRepo = async <T>(
	bindings: OriginDoShimBindings,
	name: string,
	run: (repo: Awaited<ReturnType<ArtifactsNamespace["get"]>>) => Promise<T> | T,
) => {
	const namespace = bindings.artifacts;
	if (!namespace) throw new Error("Artifacts is not bound.");
	const repo = await namespace.get(name);
	try {
		return await run(repo);
	} finally {
		repo[Symbol.dispose]?.();
	}
};

const route = <I extends z.ZodType>(
	input: I,
	run: (
		bindings: OriginDoShimBindings,
		id: string,
		input: z.infer<I>,
	) => Promise<unknown> | unknown,
	fixedId?: string,
): Route => ({ input, run: run as Route["run"], fixedId });

/** class -> method -> route: the whole surface the origin can reach. */
const ROUTES: Record<string, Record<string, Route>> = {
	ModelConversation: {
		startTurn: route(
			z
				.object({
					scope: identity.passthrough(),
					turn: workflowTurnSchema,
					options: z.object({ degraded: z.boolean().optional() }).optional(),
				})
				.strict(),
			(bindings, id, input) =>
				bindings.chat(id).startTurn(input.scope, input.turn, input.options),
		),
		noteBoxTurn: route(
			ORIGIN_SHIM_METHODS["note-box-turn"].input,
			(bindings, id, input) => bindings.chat(id).noteBoxTurn(input as never),
		),
		claudeRunnerPlacement: route(
			z.object({ candidate: z.string().min(1).max(256) }).strict(),
			(bindings, id, input) =>
				bindings.chat(id).claudeRunnerPlacement(input.candidate),
		),
	},
	ProjectEnvironment: {
		start: route(environmentWorkflowRequest, (bindings, id, input) =>
			bindings.environment(id).start(input),
		),
	},
	// UserHub and YSquaredCrew are empty shells (state is Postgres), so they
	// have no methods to reach: every call to them is 404.
	cron: {
		tick: route(
			z
				.object({
					minute: z.number().int().nonnegative(),
					scheduledTime: z.number().int().nonnegative(),
				})
				.strict(),
			async (bindings, _id, input) => {
				await bindings.tick(input);
				return null;
			},
			"minute",
		),
	},
	email: {
		send: route(
			z
				.object({
					to: z.email().max(320),
					subject: z.string().min(1).max(300),
					text: z.string().max(100_000),
					html: z.string().max(200_000),
				})
				.strict(),
			async (bindings, _id, input) => {
				await bindings.sendEmail(input);
				return null;
			},
			"auth",
		),
	},
	artifacts: {
		create: route(
			z
				.object({
					name: repoName,
					opts: z
						.object({
							description: z.string().max(1000).optional(),
							setDefaultBranch: z.string().max(200).optional(),
						})
						.optional(),
				})
				.strict(),
			(bindings, _id, input) => {
				if (!bindings.artifacts) throw new Error("Artifacts is not bound.");
				return bindings.artifacts.create(input.name, input.opts);
			},
			"namespace",
		),
		delete: route(
			z.object({ name: repoName }).strict(),
			(bindings, _id, input) => {
				if (!bindings.artifacts) throw new Error("Artifacts is not bound.");
				return bindings.artifacts.delete(input.name);
			},
			"namespace",
		),
		info: route(z.object({}).strict(), (bindings, id) =>
			withRepo(bindings, id, (repo) => repo.info()),
		),
		createToken: route(
			z
				.object({
					scope: z.enum(["read", "write"]).optional(),
					ttl: z.number().int().positive().optional(),
				})
				.strict(),
			(bindings, id, input) =>
				withRepo(bindings, id, (repo) =>
					repo.createToken(input.scope, input.ttl),
				),
		),
		revokeToken: route(
			z.object({ tokenOrId: z.string().min(1).max(2000) }).strict(),
			(bindings, id, input) =>
				withRepo(bindings, id, async (repo) =>
					repo.revokeToken ? await repo.revokeToken(input.tokenOrId) : false,
				),
		),
		log: route(
			z
				.object({
					opts: z
						.object({
							ref: z.string().max(500).optional(),
							limit: z.number().int().positive().max(1000).optional(),
						})
						.optional(),
				})
				.strict(),
			(bindings, id, input) =>
				withRepo(bindings, id, (repo) => repo.log(input.opts)),
		),
		readCommit: route(
			z.object({ hash: z.string().min(1).max(200) }).strict(),
			(bindings, id, input) =>
				withRepo(bindings, id, (repo) => repo.readCommit(input.hash)),
		),
		readTree: route(
			z.object({ hash: z.string().min(1).max(200) }).strict(),
			(bindings, id, input) =>
				withRepo(bindings, id, (repo) => repo.readTree(input.hash)),
		),
		readBlob: route(
			z.object({ hash: z.string().min(1).max(200) }).strict(),
			(bindings, id, input) =>
				withRepo(bindings, id, async (repo) =>
					blobToJson(await repo.readBlob(input.hash)),
				),
		),
	},
};

const fail = (status: number, error: string, code?: string) =>
	Response.json(code ? { error, code } : { error }, {
		status,
		headers: { "cache-control": "no-store" },
	});

/**
 * 404 unless the secret is set (32+ characters), 405 for anything but POST,
 * 404 for a class, id or method that is not on the allow-list, 413 for a big
 * body, 401 for a bad signature, stale timestamp or repeated nonce, 400 for a
 * body that does not fit the method, 503 when the call itself fails.
 */
export async function routeOriginDoShim(
	request: Request,
	deps: {
		readonly secret: string | undefined;
		readonly replay: TurnBoxReplayGuard;
		readonly bindings: OriginDoShimBindings;
		readonly now?: () => number;
	},
): Promise<Response> {
	if (!deps.secret || deps.secret.length < 32)
		return new Response(null, { status: 404 });
	const path = new URL(request.url).pathname;
	const parts = path.slice(ORIGIN_DO_SHIM_PREFIX.length).split("/");
	if (parts.length !== 3) return fail(404, "Unknown call.");
	const [className, rawId, method] = parts;
	let id: string;
	try {
		id = decodeURIComponent(rawId);
	} catch {
		return fail(404, "Unknown call.");
	}
	const spec = Object.hasOwn(ROUTES, className)
		? ROUTES[className][method]
		: undefined;
	if (
		!spec ||
		!Object.hasOwn(ROUTES[className], method) ||
		!id ||
		id.length > 500
	)
		return fail(404, "Unknown call.");
	if (spec.fixedId !== undefined && spec.fixedId !== id)
		return fail(404, "Unknown call.");
	if (request.method !== "POST") return fail(405, "POST only.");
	let body: string;
	try {
		body = await readBoundedRequestBody(request, SHIM_MAX_BODY_BYTES);
	} catch {
		return fail(413, "Body too large.");
	}
	const now = (deps.now ?? Date.now)();
	const timestamp = request.headers.get(ORIGIN_TIMESTAMP_HEADER) ?? "";
	const nonce = request.headers.get(ORIGIN_NONCE_HEADER) ?? "";
	const signature = request.headers.get(ORIGIN_SIGNATURE_HEADER) ?? "";
	if (
		!nonce ||
		nonce.length > 128 ||
		!(await verifyOriginCall(
			deps.secret,
			{ timestamp, nonce, method: "POST", path, body, signature },
			now,
		)) ||
		!deps.replay.consume(
			`do-shim:${nonce}`,
			Number(timestamp) + ORIGIN_SIGNATURE_SKEW_MS + 1_000,
			now,
		)
	)
		return fail(401, "Bad signature.");
	let parsed: unknown;
	try {
		parsed = spec.input.parse(body ? JSON.parse(body) : {});
	} catch {
		return fail(400, "Body does not fit the method.");
	}
	try {
		const result = await spec.run(deps.bindings, id, parsed as never);
		return Response.json(result ?? null, {
			headers: { "cache-control": "no-store" },
		});
	} catch (error) {
		console.warn("An origin Durable Object call failed.", {
			class: className,
			method,
			name: error instanceof Error ? error.name : typeof error,
		});
		return fail(503, "The call failed.");
	}
}
