import { expect, it } from "vitest";
import type { HandoffPlanView, LocalSessionSummary } from "./desktop-bridge";
import {
	filterSessions,
	handoffBlocker,
	initialChoices,
	sessionMeta,
	sessionTitle,
} from "./desktop-handoff";

const session: LocalSessionSummary = {
	tool: "claude",
	agent: "claude",
	id: "s1",
	title: "Fix the parser",
	folder: "/home/a/code/app",
	display: "~/code/app",
	repository: "acme/app",
	branch: "main",
	updatedAt: 0,
	messages: 42,
	bytes: 100,
};

const plan = (overrides: Partial<HandoffPlanView> = {}): HandoffPlanView => ({
	session: { agentName: "Claude Code", title: "x", folder: "~/a", messages: 2 },
	target: {
		kind: "project",
		repository: "acme/app",
		projectName: "app",
		newProject: false,
	},
	branch: {
		name: "ytimesy/main-1a2b",
		from: "main",
		visibility: "private",
		trackedChanged: [],
		untracked: ["notes.md"],
		skipped: 0,
		wholeFolder: false,
	},
	secretNames: [],
	needs: [],
	...overrides,
});

it("starts from pushing nothing untracked and uploading no secret", () => {
	expect(initialChoices()).toEqual({
		pushUntracked: false,
		allowPublic: false,
		secretNames: [],
	});
	expect(
		initialChoices(
			plan({
				target: {
					kind: "no-repository",
					reason: "no-git",
					canCreateRepository: true,
					suggestedName: "scratch",
				},
			}),
		).createRepository,
	).toBe("scratch");
});

it("lets a ready plan run", () => {
	expect(handoffBlocker(plan(), initialChoices())).toBeNull();
});

it("asks before untracked files go to a public repository", () => {
	const publicPlan = plan({
		branch: {
			...(plan().branch as NonNullable<HandoffPlanView["branch"]>),
			visibility: "public",
		},
	});
	const choices = { ...initialChoices(), pushUntracked: true };
	expect(handoffBlocker(publicPlan, choices)).toMatch(/public/);
	expect(
		handoffBlocker(publicPlan, { ...choices, allowPublic: true }),
	).toBeNull();
	expect(handoffBlocker(publicPlan, initialChoices())).toBeNull();
});

it("needs GitHub access, or a valid new repository name", () => {
	expect(
		handoffBlocker(
			plan({
				target: {
					kind: "grant-access",
					repository: "acme/app",
					connectUrl: "https://github.com/apps/x",
				},
			}),
			initialChoices(),
		),
	).toMatch(/access/);
	const noRepo = (canCreateRepository: boolean) =>
		plan({
			target: {
				kind: "no-repository",
				reason: "no-remote",
				canCreateRepository,
				suggestedName: "app",
			},
		});
	expect(handoffBlocker(noRepo(false), initialChoices())).toMatch(/gh/);
	expect(
		handoffBlocker(noRepo(true), {
			...initialChoices(),
			createRepository: "bad name",
		}),
	).toMatch(/Name/);
	expect(
		handoffBlocker(noRepo(true), {
			...initialChoices(),
			createRepository: "app",
		}),
	).toBeNull();
});

it("shows what else the CLI still needs", () => {
	expect(
		handoffBlocker(plan({ needs: ["too many files"] }), initialChoices()),
	).toBe("too many files");
});

it("describes and finds sessions", () => {
	expect(sessionMeta(session)).toBe(
		"Claude Code · ~/code/app · main · 42 messages",
	);
	expect(sessionTitle({ ...session, title: null })).toBe("Session in app");
	expect(filterSessions([session], "parser app")).toHaveLength(1);
	expect(filterSessions([session], "acme")).toHaveLength(1);
	expect(filterSessions([session], "codex")).toHaveLength(0);
	expect(filterSessions([session], "  ")).toHaveLength(1);
});
