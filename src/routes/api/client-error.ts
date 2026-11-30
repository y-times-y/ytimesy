import { createFileRoute } from "@tanstack/react-router";

/**
 * A browser's report of an error the app's error screen showed
 * (features/app/app-status.tsx): the message and stack, the path and build,
 * never page data. Logged for Workers observability; no session, no database.
 */
const NUMBER_FIELDS = [
	"heapMB",
	"lastHeapMB",
	"limitMB",
	"uptimeS",
	"domNodes",
	"rows",
	"frames",
	"images",
	"canvases",
	"sockets",
	"animations",
	"deviceMemoryGB",
	"dpr",
	"windowW",
	"windowH",
	"screenW",
	"screenH",
	"cores",
	"lastActionMsAgo",
	"lastSeenMsAgo",
] as const;

const counts = (body: Record<string, unknown>) =>
	Object.fromEntries(
		NUMBER_FIELDS.flatMap((name) => {
			const value = body[name];
			return typeof value === "number" && Number.isFinite(value) && value >= 0
				? [[name, Math.round(value * 100) / 100]]
				: [];
		}),
	);

const cut = (value: unknown, max: number) =>
	typeof value === "string" ? value.slice(0, max) : "";

export const Route = createFileRoute("/api/client-error")({
	server: {
		handlers: {
			POST: async ({ request }) => {
				const text = await request.text().catch(() => "");
				if (text.length > 16_000) return new Response(null, { status: 413 });
				let body: Record<string, unknown> = {};
				try {
					body = JSON.parse(text) as Record<string, unknown>;
				} catch {
					return new Response(null, { status: 400 });
				}
				console.warn("client.error", {
					message: cut(body.message, 300),
					stack: cut(body.stack, 3_000),
					path: cut(body.path, 200).replace(/[?#].*$/, ""),
					build: cut(body.build, 64),
					kind: cut(body.kind, 24),
					boundary: cut(body.boundary, 24),
					route: cut(body.route, 200),
					lostBuild: cut(body.lostBuild, 64),
					hiddenAtEnd: body.hiddenAtEnd === true,
					gpu: cut(body.gpu, 120),
					chrome: cut(body.chrome, 16),
					platform: cut(body.platform, 40),
					recent: cut(body.recent, 200),
					foreground: body.foreground === true,
					lite: body.lite === true,
					...counts(body),
				});
				return new Response(null, { status: 204 });
			},
		},
	},
});
