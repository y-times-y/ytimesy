import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agentTurnInstructions } from "../server/services/agent-turn-instructions";
import { systemPrompt } from "../server/services/claude-code-runner";
import {
	GITHUB_CREDENTIAL_REFUSAL,
	githubCredentialRefusal,
} from "./github-credential-request";
import { leanToolInstructions } from "./lean-tool-instructions";
import { pullRequestNote } from "./pull-request-handoff-item";
import {
	PULL_REQUEST_INSTRUCTIONS,
	PULL_REQUEST_REMINDER,
} from "./pull-request-tools";

/** What taught agents to ask for a token or to open the pull request themselves. */
const BANNED = [
	/\bgh (auth|pr create|pr merge|repo)\b/i,
	/\bGH_TOKEN\b/,
	/GITHUB_TOKEN/,
	/gitlab mcp/i,
	/open (it|the pr|the pull request) yourself/i,
	/ask (the user )?for a (github )?token/i,
];

/** Files whose text is shown to a model; tests, the CLI and secret-pattern detectors are not. */
function instructionSources(dir: string, found: string[] = []) {
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) instructionSources(path, found);
		else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
			found.push(path);
	}
	return found;
}

describe("pull request instructions", () => {
	it("tell the agent GitHub is connected, that gh works without a token, and what to say", () => {
		expect(PULL_REQUEST_INSTRUCTIONS).toMatch(/already connected/);
		expect(PULL_REQUEST_INSTRUCTIONS).toMatch(
			/`gh` works for this project's .*never ask for a token/,
		);
		expect(PULL_REQUEST_INSTRUCTIONS).toContain(
			"Pushed branch <name>; the pull request is opened automatically.",
		);
		expect(PULL_REQUEST_INSTRUCTIONS).toContain("request_push_approval");
		expect(PULL_REQUEST_INSTRUCTIONS.length).toBeLessThan(450);
	});

	it("reach the lean surfaces' prompt", () => {
		expect(
			leanToolInstructions("core", { gitRemote: true } as never),
		).toContain(PULL_REQUEST_INSTRUCTIONS);
	});

	it("are in every prompt builder's source", () => {
		for (const file of [
			"src/server/services/agent-turn-instructions.ts",
			"src/server/services/claude-code-runner.ts",
			"src/domain/lean-tool-instructions.ts",
		])
			expect(readFileSync(file, "utf8")).toMatch(
				/pullRequestInstructions|PULL_REQUEST_INSTRUCTIONS/,
			);
	});

	it("are not contradicted by any other model-facing text", () => {
		const own = "src/domain/pull-request-tools.ts";
		const offenders: string[] = [];
		for (const file of instructionSources("src")) {
			if (file === own) continue;
			const text = readFileSync(file, "utf8");
			for (const banned of BANNED)
				if (banned.test(text)) offenders.push(`${file}: ${banned}`);
		}
		// Allowed: detection of pasted secrets, the shell-title mapper, the
		// machine's own gh command (a program, not text for a model) and the
		// local-import CLI and desktop hand-offs (the user's own machine, not the agent's).
		const allowed =
			/pasted-secrets\.ts|command-activity-title\.ts|github-credential-request\.ts|machine-gh\.ts|local-import|desktop-handoff\.ts/;
		expect(offenders.filter((line) => !allowed.test(line))).toEqual([]);
	});
});

describe("no pull request tool", () => {
	it("is added: the handoff does it server-side", () => {
		const tools = readFileSync("src/domain/pull-request-tools.ts", "utf8");
		expect(tools).not.toMatch(/open_pull_request|pull_request_status/);
	});
});

describe("pullRequestNote", () => {
	const opened = (id: string, number: number, draft = true) =>
		({
			kind: "notice",
			id,
			message: "Opened",
			pullRequest: {
				state: "opened",
				number,
				url: `https://github.com/acme/app/pull/${number}`,
				draft,
				created: true,
			},
		}) as never;

	it("quotes the newest handoff's number and link, null before any", () => {
		expect(pullRequestNote([])).toBeNull();
		const note = pullRequestNote([opened("a", 7), opened("b", 128)]);
		expect(note).toContain("draft PR #128");
		expect(note).toContain("https://github.com/acme/app/pull/128");
	});

	it("reaches the Claude Code system prompt and a resumed session's request", () => {
		const prompt = systemPrompt("/w", false, undefined, undefined, "NOTE-LINE");
		expect(prompt).toContain(PULL_REQUEST_INSTRUCTIONS);
		expect(prompt).toContain("NOTE-LINE");
		expect(PULL_REQUEST_REMINDER("NOTE-LINE")).toMatch(
			/`gh` works, no token needed.*NOTE-LINE/,
		);
	});
});

describe("pull request instructions on the person's own computer", () => {
	const lean = (onComputer: boolean) =>
		leanToolInstructions("core", { gitRemote: true, onComputer } as never);
	const full = (onComputer: boolean) =>
		agentTurnInstructions({
			session: {},
			tools: {},
			plugins: [],
			projectKnowledge: null,
			onComputer,
		} as never);

	it("a cloud chat knows gh works", () => {
		for (const text of [lean(false), full(false)])
			expect(text).toContain("`gh` works");
	});

	it("a computer chat gets no pull request or gh text at all", () => {
		for (const text of [lean(true), full(true)]) {
			expect(text).not.toContain(PULL_REQUEST_INSTRUCTIONS);
			expect(text).not.toContain("`gh` works");
			expect(text).not.toContain("request_push_approval");
			expect(text).not.toContain("opened automatically");
			expect(text).not.toContain("gh auth");
		}
	});

	it("a cloud chat keeps the block in both builders", () => {
		expect(lean(false)).toContain(PULL_REQUEST_INSTRUCTIONS);
		expect(full(false)).toContain(PULL_REQUEST_INSTRUCTIONS);
	});

	it("the resumed-session reminder is empty on a computer", () => {
		expect(PULL_REQUEST_REMINDER("N")).toMatch(/`gh` works, no token needed/);
		expect(PULL_REQUEST_REMINDER("N", true)).toBe("");
	});

	it("only a cloud chat refuses a GitHub login request with the cloud text", () => {
		expect(githubCredentialRefusal(false)).toBe(GITHUB_CREDENTIAL_REFUSAL);
		expect(githubCredentialRefusal(true)).toContain("gh auth login");
		expect(githubCredentialRefusal(true)).not.toContain("platform opens");
	});
});
