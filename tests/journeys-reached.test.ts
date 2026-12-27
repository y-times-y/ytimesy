import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { reachedJourneys } from "../packages/desktop/e2e/journeys-reached.mjs";

/**
 * A pull request that edits the shared journey code runs the journeys the edit
 * can reach. Too few would let a broken journey through to main.
 */
const shared = `
import { join } from "node:path";
export type Options = { slow?: boolean };
const LIMIT = 5;
async function boot() { return join("a", String(LIMIT)); }
export class App {
	readonly log = new Log();
	constructor(readonly name: string) {}
	async rename(to: string) { return this.type(to); }
	private async type(text: string) { return text; }
	async archive() { return 1; }
}
export async function journey(run: (app: App) => Promise<void>) {
	await boot();
	await run(new App("x"));
}
`;
const journeys = {
	rename: 'journey(async (app) => { await app.rename("b"); });',
	archive: "journey(async (app) => { await app.archive(); });",
	open: "journey(async (app) => {});",
	unit: "expect(1).toBe(1);",
	other: "expect(2).toBe(2);",
};
/** Every journey that starts the app. */
const EVERY = ["rename", "archive", "open"];
const reach = (after: string, before = shared) =>
	reachedJourneys([{ before, after }], journeys);

describe("a change to the shared journey code", () => {
	test("in one method runs the journeys that call it", () => {
		expect(reach(shared.replace("return 1", "return 2"))).toEqual(["archive"]);
	});
	test("is followed through what calls it", () => {
		expect(reach(shared.replace("{ return text; }", "{ return ''; }"))).toEqual(
			["rename"],
		);
	});
	test("in what every journey starts with runs all that start it", () => {
		expect(reach(shared.replace("LIMIT = 5", "LIMIT = 6"))).toEqual(EVERY);
		expect(reach(shared.replace("new Log()", "new Log(1)"))).toEqual(EVERY);
		expect(reach(shared.replace("name: string) {}", "name = '') {}"))).toEqual(
			EVERY,
		);
	});
	test("outside any declaration runs them all", () => {
		expect(reach(`${shared}\nprocess.env.SLOW = "1";`)).toBe("all");
	});
	test("that takes a method away runs its callers", () => {
		expect(reach(shared.replace("async archive() { return 1; }", ""))).toEqual([
			"archive",
		]);
	});
	test("follows an import that comes from elsewhere now", () => {
		expect(reach(shared.replace("node:path", "./path"))).toEqual(EVERY);
	});
	test("that reaches nearly every journey runs them all", () => {
		const { unit: _, other: __, ...starting } = journeys;
		const after = shared.replace("LIMIT = 5", "LIMIT = 6");
		expect(reachedJourneys([{ before: shared, after }], starting)).toBe("all");
	});
	test("only in comments, types or new unused helpers runs none", () => {
		expect(reach(`// a note\n${shared}`)).toEqual([]);
		expect(reach(shared.replace("slow?: boolean", "slow?: number"))).toEqual(
			[],
		);
		expect(reach(`${shared}\nexport const added = 1;`)).toEqual([]);
	});
	test("in one shared file is followed into another", () => {
		const helper = "export async function tidy(app) { await app.archive(); }";
		expect(
			reachedJourneys(
				[
					{ before: shared, after: shared.replace("return 1", "return 2") },
					{ before: helper, after: helper },
				],
				{
					...journeys,
					tidied: "journey(async (app) => { await tidy(app); });",
				},
			),
		).toEqual(["archive", "tidied"]);
	});
});

describe("the real shared journey code", () => {
	const dir = "packages/desktop/e2e";
	const harness = readFileSync(`${dir}/harness.ts`, "utf8");
	const real = Object.fromEntries(
		readdirSync(`${dir}/journeys`)
			.filter((file) => file.endsWith(".e2e.ts"))
			.map((file) => [file, readFileSync(`${dir}/journeys/${file}`, "utf8")]),
	);
	/** The journeys reached when the first statement of a method changes. */
	const changed = (signature: string) => {
		const at = harness.indexOf("{\n", harness.indexOf(signature));
		expect(harness).toContain(signature);
		return reachedJourneys(
			[
				{
					before: harness,
					after: `${harness.slice(0, at)}{\nvoid 0;${harness.slice(at + 1)}`,
				},
			],
			real,
		);
	};
	test("starting the app reaches every journey", () => {
		expect(changed("private async launch()")).toBe("all");
	});
	test("a sidebar card's method reaches exactly the journeys that name it", () => {
		const users = Object.keys(real).filter((file) =>
			real[file]?.includes("hoverThreadCard"),
		);
		expect(users.length).toBeGreaterThan(0);
		expect(changed("async hoverThreadCard(")).toEqual(users);
	});
});
