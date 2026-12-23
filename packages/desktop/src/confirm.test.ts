import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
	confirmChatFolder,
	confirmCliUpdate,
	confirmComputerUse,
	confirmHandoff,
	confirmMove,
	confirmPair,
	confirmPush,
	type MessageBox,
} from "./confirm.ts";
import {
	devAutoConfirm,
	devComputerAnswers,
	devMoveAnswer,
} from "./dev-hooks.ts";

const answer = (response: number) =>
	vi.fn<MessageBox>(async () => ({ response }));
const sha = "a".repeat(40);

it("asks before pushing, names the commit, repository and branch, and defaults to Cancel", async () => {
	const show = answer(1);
	const ok = await confirmPush({
		show,
		autoAccept: false,
		request: { owner: "acme", name: "app", branch: "fix-1", newId: sha },
	});
	expect(ok).toBe(true);
	const options = show.mock.calls[0]?.[0];
	expect(options?.buttons).toEqual(["Cancel", "Push"]);
	expect(options?.defaultId).toBe(0);
	expect(options?.cancelId).toBe(0);
	const text = `${options?.message} ${options?.detail}`;
	expect(text).toContain("acme/app");
	expect(text).toContain("fix-1");
	expect(text).toContain("aaaaaaa");
});

it("shows the chosen folder's path and defaults to Cancel when asking about a chat's folder", async () => {
	const show = answer(1);
	expect(
		await confirmChatFolder({
			show,
			autoAccept: false,
			folder: "/Users/a/code/app",
		}),
	).toBe(true);
	const options = show.mock.calls[0]?.[0];
	expect(options?.detail).toContain("/Users/a/code/app");
	expect(options?.buttons).toEqual(["Cancel", "Use this folder"]);
	expect(options?.defaultId).toBe(0);
	expect(
		await confirmChatFolder({
			show: answer(0),
			autoAccept: false,
			folder: "/x",
		}),
	).toBe(false);
});

it("does nothing when the person cancels or closes the dialog", async () => {
	for (const response of [0, -1])
		expect(
			await confirmPush({
				show: answer(response),
				autoAccept: false,
				request: { owner: "a", name: "b", branch: "c", newId: sha },
			}),
		).toBe(false);
});

it("names what a hand-off uploads, including files and a new public repository", async () => {
	const show = answer(1);
	await confirmHandoff({
		show,
		autoAccept: false,
		request: {
			session: { tool: "claude", id: "0123456789abcdef" },
			choices: {
				pushUntracked: true,
				allowPublic: true,
				createRepository: "me/new-repo",
			},
		},
	});
	const text = JSON.stringify(show.mock.calls[0]?.[0]);
	expect(text).toContain("claude");
	expect(text).toContain("untracked");
	expect(text).toContain("me/new-repo");
	expect(text).toContain("public");
	expect(show.mock.calls[0]?.[0].buttons[0]).toBe("Cancel");
});

it("names the site a computer pairs with", async () => {
	const show = answer(1);
	await confirmPair({
		show,
		autoAccept: false,
		edge: "https://edge.ytimesy.com",
	});
	expect(JSON.stringify(show.mock.calls[0]?.[0])).toContain("edge.ytimesy.com");
});

it("auto-accepts without a dialog only when told to", async () => {
	const show = answer(0);
	expect(
		await confirmPair({ show, autoAccept: true, edge: "https://ytimesy.com" }),
	).toBe(true);
	expect(show).not.toHaveBeenCalled();
});

it("auto-accepts only in an unpackaged app that asks for it", () => {
	const env = { YTIMESY_DEV_AUTO_CONFIRM: "1" };
	expect(devAutoConfirm({ packaged: true, env })).toBe(false);
	expect(devAutoConfirm({ packaged: false, env })).toBe(true);
	expect(devAutoConfirm({ packaged: false, env: {} })).toBe(false);
});

it("answers the move question from a file only in an unpackaged app that names one", () => {
	const env = { YTIMESY_DEV_MOVE_QUESTION: "/nowhere/question" };
	expect(devMoveAnswer({ packaged: true, env })).toBeUndefined();
	expect(devMoveAnswer({ packaged: false, env: {} })).toBeUndefined();
	expect(devMoveAnswer({ packaged: false, env })).toBeTypeOf("function");
});

it("asks before the agent uses an app: Deny is the default, and the three answers map", async () => {
	const request = {
		app: "Notes",
		tier: "normal" as const,
		remote: false,
		action: "read",
	};
	const show = answer(0);
	expect(await confirmComputerUse({ show, autoAccept: false, request })).toBe(
		"deny",
	);
	const options = show.mock.calls[0]?.[0];
	expect(options?.buttons).toEqual([
		"Deny",
		"Allow once",
		"Allow for this chat",
		"Always allow this app",
	]);
	expect(options?.defaultId).toBe(0);
	expect(options?.cancelId).toBe(0);
	expect(
		await confirmComputerUse({ show: answer(1), autoAccept: false, request }),
	).toBe("once");
	expect(
		await confirmComputerUse({ show: answer(2), autoAccept: false, request }),
	).toBe("chat");
	expect(
		await confirmComputerUse({ show: answer(3), autoAccept: false, request }),
	).toBe("always");
});

it("does not offer 'Always allow' for a turn started on another device (a saved yes covers this window only)", async () => {
	const show = answer(0);
	await confirmComputerUse({
		show,
		autoAccept: false,
		request: { app: "Notes", tier: "normal", remote: true, action: "read" },
	});
	expect(show.mock.calls[0]?.[0]?.buttons).toEqual([
		"Deny",
		"Allow once",
		"Allow for this chat",
	]);
});

it("offers a sensitive app only 'Allow once', and says when the chat was started elsewhere", async () => {
	const show = answer(1);
	await confirmComputerUse({
		show,
		autoAccept: false,
		request: {
			app: "Terminal",
			tier: "sensitive",
			remote: true,
			action: "type",
		},
	});
	const options = show.mock.calls[0]?.[0];
	expect(options?.buttons).toEqual(["Deny", "Allow once"]);
	expect(options?.detail).toContain("started from another device");
	expect(options?.detail).toContain("every time");
});

it("takes a development answer without a dialog, only in an unpackaged app", async () => {
	const show = answer(0);
	const dev = devComputerAnswers({
		packaged: false,
		env: { YTIMESY_DEV_COMPUTER_ANSWERS: "once, chat,always,nonsense" },
	});
	expect(dev?.()).toBe("once");
	expect(dev?.()).toBe("chat");
	expect(dev?.()).toBe("always");
	expect(dev?.()).toBe("deny");
	expect(
		await confirmComputerUse({
			show,
			autoAccept: false,
			devAnswer: () => "chat",
			request: { app: "Notes", tier: "normal", remote: false, action: "read" },
		}),
	).toBe("chat");
	expect(show).not.toHaveBeenCalled();
	expect(
		devComputerAnswers({
			packaged: true,
			env: { YTIMESY_DEV_COMPUTER_ANSWERS: "once" },
		}),
	).toBeUndefined();
});

it("a Stop closes the computer question as a No, for the dialog and for a development answer alike", async () => {
	const request = {
		app: "Notes",
		tier: "normal" as const,
		remote: false,
		action: "read",
	};
	// The dialog is given the signal, and the question ends when it fires.
	const controller = new AbortController();
	const show = vi.fn(() => new Promise<{ response: number }>(() => undefined));
	const pending = confirmComputerUse({
		show,
		autoAccept: false,
		signal: controller.signal,
		request,
	});
	controller.abort();
	expect(await pending).toBe("deny");
	expect(
		(show.mock.calls as unknown as [{ signal?: AbortSignal }][])[0]?.[0],
	).toMatchObject({ signal: controller.signal });
	// A development answer that is slow to come is cut off the same way.
	const slow = new AbortController();
	const waiting = confirmComputerUse({
		show: answer(1),
		autoAccept: false,
		signal: slow.signal,
		devAnswer: () =>
			new Promise((resolve) => setTimeout(() => resolve("once"), 5_000)),
		request,
	});
	slow.abort();
	expect(await waiting).toBe("deny");
});

it("puts every bridge call that moves data or code behind the confirmation", () => {
	const dir = path.dirname(fileURLToPath(import.meta.url));
	const read = (file: string) => fs.readFileSync(path.join(dir, file), "utf8");
	expect(read("local/host.ts")).toMatch(/confirmPush\(/);
	expect(read("local/host.ts")).toMatch(/confirmPair\(/);
	expect(read("main.ts")).toMatch(/confirmHandoff\(/);
});

const move = {
	branch: "ytimesy/abcd1234",
	repository: "acme/app",
	newRepository: false,
	files: ["seed.csv", "data/a.txt"],
	secrets: ["TOKEN", "API_URL"],
	historyItems: 12,
};

it("lists what a move to the cloud sends, names only, and defaults to Cancel", async () => {
	const show = answer(1);
	expect(await confirmMove({ show, autoAccept: false, request: move })).toBe(
		true,
	);
	const options = show.mock.calls[0]?.[0];
	const text = `${options?.message} ${options?.detail}`;
	for (const part of [
		"acme/app",
		"ytimesy/abcd1234",
		"seed.csv",
		"data/a.txt",
		"TOKEN",
		"API_URL",
		"12",
	])
		expect(text).toContain(part);
	expect(options?.buttons).toEqual(["Cancel", "Move"]);
	expect(options?.defaultId).toBe(0);
	expect(options?.cancelId).toBe(0);
});

it("adds one line to a move's dialog when the messages contain what look like keys", async () => {
	const show = answer(1);
	await confirmMove({
		show,
		autoAccept: false,
		request: { ...move, messagesHaveKeys: true },
	});
	expect(show.mock.calls[0]?.[0]?.detail).toContain(
		"Messages contain what look like keys; they move with the history.",
	);
	const other = answer(1);
	await confirmMove({ show: other, autoAccept: false, request: move });
	expect(other.mock.calls[0]?.[0]?.detail).not.toContain("look like keys");
});

it("denies a move when the person cancels, closes the dialog or the dialog fails to answer a yes", async () => {
	for (const response of [0, -1, 2])
		expect(
			await confirmMove({
				show: answer(response),
				autoAccept: false,
				request: move,
			}),
		).toBe(false);
});

it("says a new repository is new and caps a long file list", async () => {
	const show = answer(0);
	await confirmMove({
		show,
		autoAccept: false,
		request: {
			...move,
			newRepository: true,
			files: Array.from({ length: 80 }, (_, i) => `f${i}.txt`),
		},
	});
	const text = String(show.mock.calls[0]?.[0].detail);
	expect(text).toContain("New private repository");
	expect(text).toContain("and 55 more");
	expect(text).not.toContain("f79.txt");
});

it("asks before updating a CLI, shows the exact command, and defaults to Cancel", async () => {
	const show = answer(1);
	const request = {
		name: "Claude Code",
		from: "2.1.300",
		to: "2.1.337",
		command: "claude update",
	};
	expect(await confirmCliUpdate({ show, autoAccept: false, request })).toBe(
		true,
	);
	const options = show.mock.calls[0]?.[0];
	expect(options?.buttons).toEqual(["Cancel", "Update"]);
	expect(options?.defaultId).toBe(0);
	expect(options?.message).toContain("2.1.300");
	expect(options?.message).toContain("2.1.337");
	expect(options?.detail).toContain("claude update");
	expect(options?.detail).toContain("never uses sudo");
	expect(
		await confirmCliUpdate({ show: answer(0), autoAccept: false, request }),
	).toBe(false);
});
