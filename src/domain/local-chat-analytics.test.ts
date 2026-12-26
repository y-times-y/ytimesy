import { expect, it } from "vitest";
import { analyticsEvents, serverAnalyticsEvents } from "./analytics";

/**
 * Local chats are private (docs/local-execution.md, "Privacy and telemetry"):
 * the events a local chat can cause carry only these property names, none of
 * which can hold a prompt, reply, file name, path, tool output or repository
 * detail. Adding a property means adding it here on purpose.
 */
const ALLOWED_PROPERTIES = new Set([
	"runtime",
	"role",
	"place",
	"outcome",
	"duration_ms",
	"name",
	"agent",
	"error_class",
]);

function keysOf(schemas: Record<string, unknown>) {
	const found: [string, string][] = [];
	for (const [event, schema] of Object.entries(schemas)) {
		const shape = (schema as { shape?: Record<string, unknown> }).shape;
		for (const key of Object.keys(shape ?? {})) found.push([event, key]);
	}
	return found;
}

it("lets the local-chat events carry only allow-listed property names", () => {
	const local = {
		turn_started: serverAnalyticsEvents.turn_started,
		turn_finished: serverAnalyticsEvents.turn_finished,
		desktop_event: analyticsEvents.desktop_event,
		local_handoff_finished: analyticsEvents.local_handoff_finished,
	};
	const keys = keysOf(local);
	expect(keys.length).toBeGreaterThan(0);
	for (const [event, key] of keys)
		expect(ALLOWED_PROPERTIES.has(key), `${event}.${key}`).toBe(true);
});

it("drops free text, paths and model output sent with a local turn event", () => {
	const parsed = serverAnalyticsEvents.turn_finished.parse({
		runtime: "api",
		role: "lead",
		place: "device",
		outcome: "failed",
		duration_ms: 12,
		prompt: "fix /Users/a/secret/app.ts",
		folder: "/Users/a/secret",
		output: "model said",
		error: "ENOENT /Users/a",
	});
	expect(Object.keys(parsed).sort()).toEqual([
		"duration_ms",
		"outcome",
		"place",
		"role",
		"runtime",
	]);
	// The desktop event names only the kind of thing that happened.
	expect(
		analyticsEvents.desktop_event.safeParse({ name: "/Users/a/secret" })
			.success,
	).toBe(false);
});
