import { describe, expect, it } from "vitest";
import {
	networkWord,
	secretNameTyped,
	secretsCardNote,
	secretsCardTitle,
	setupLine,
	setupWord,
} from "@/lib/project-settings";

const NOW = Date.parse("2027-01-02T12:00:00Z");
const build = (status: "running" | "ready" | "failed", rebuild = false) => ({
	id: "b",
	status,
	rebuild,
	startedAt: "2027-01-02T10:00:00Z",
	completedAt: status === "running" ? null : "2027-01-02T10:00:00Z",
	errorMessage: null,
	failure: null,
});
const setup = (status: string, last: ReturnType<typeof build> | null = null) => ({
	id: "w",
	status,
	errorMessage: null,
	build: last,
});

describe("a project's machine setup", () => {
	it("is one word on the settings row", () => {
		expect(setupWord(undefined)).toBe("");
		expect(setupWord(null)).toBe("Not set up");
		expect(setupWord(setup("installing"))).toBe("Setting up");
		expect(setupWord(setup("ready", build("running", true)))).toBe("Setting up");
		expect(setupWord(setup("ready", build("failed", true)))).toBe("Failed");
		expect(setupWord(setup("ready", build("ready")))).toBe("Ready");
	});

	it("says when, and that a failed rebuild keeps the earlier one", () => {
		expect(setupLine(setup("ready", build("ready")), NOW)).toEqual({
			title: "Environment ready",
			when: "Built 2h ago",
		});
		expect(setupLine(setup("ready", build("failed", true)), NOW).title).toBe(
			"Last rebuild failed. Still using the previous setup.",
		);
		expect(setupLine(setup("failed"), NOW)).toEqual({
			title: "Setup failed",
			when: null,
		});
	});
});

describe("secrets", () => {
	const runtime = { name: "A", secretKind: "runtime", reason: "" } as const;
	const plain = { name: "B", secretKind: "environment", reason: "" } as const;

	it("are named as the server stores them while typed", () => {
		expect(secretNameTyped("resend-api key")).toBe("RESEND_API_KEY");
	});

	it("say how many are needed, and whether they replace one", () => {
		expect(secretsCardTitle([runtime])).toBe("The agent needs a secret");
		expect(secretsCardTitle([runtime, plain])).toBe("The agent needs 2 values");
		expect(secretsCardTitle([{ ...runtime, replace: true }])).toBe(
			"The agent needs a new value",
		);
	});

	it("say where they go, and that a plain setting is not hidden", () => {
		expect(secretsCardNote([runtime])).toBe(
			"Saved encrypted to project settings.",
		);
		expect(secretsCardNote([plain])).toBe(
			"Saved to project settings, visible in output.",
		);
		expect(secretsCardNote([plain, runtime])).toContain("skipped");
	});
});

it("names the internet access as the web does", () => {
	expect(networkWord(undefined)).toBe("");
	expect(networkWord({ mode: "allowlist", domains: [] })).toBe("Allowlist only");
});
