import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	deviceMemoryPort,
	localChatProject,
	localMemoryEnabled,
	saveLocalMemoryEnabled,
} from "./device-memory";

let base: string;
let memoryDir: string;
let folder: string;
beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "devmem-"));
	memoryDir = path.join(base, "memory");
	folder = path.join(base, "web");
	fs.mkdirSync(folder);
	execFileSync("git", ["init", "-q"], { cwd: folder });
	execFileSync(
		"git",
		["remote", "add", "origin", "https://github.com/acme/web.git"],
		{ cwd: folder },
	);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const ownerOf = (id: string) => ({ id, userId: "u1", projectId: null });
const port = () =>
	deviceMemoryPort({ memoryDir, folder: async () => folder }) as unknown as (
		owner: ReturnType<typeof ownerOf>,
	) => Promise<{
		attach: (
			messages: unknown[],
			items: unknown[],
			workspace: () => Promise<never>,
		) => Promise<{ messages: { content: unknown }[] }>;
		tools: Record<
			string,
			{ execute: (i: unknown, o: unknown) => Promise<string> }
		>;
	} | null>;
const run = (
	tools: Record<
		string,
		{ execute: (i: unknown, o: unknown) => Promise<string> }
	>,
	name: string,
	input: unknown,
) => tools[name].execute(input, { toolCallId: "t", messages: [] });

describe("memory of a chat on this computer (the turnMemory port)", () => {
	it("reads the project from the folder's origin remote", async () => {
		expect((await localChatProject(folder))?.fullName).toBe("acme/web");
		expect(await localChatProject(null)).toBeNull();
	});

	it("writes files and git commits under the app's folder, and a fresh chat on the project reads them; no network call is made", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		const first = await port()(ownerOf("11111111-1111-4111-8111-111111111111"));
		expect(first).not.toBeNull();
		const tools = first?.tools ?? {};
		expect(
			await run(tools, "write_memory", {
				text: "The staging database is called nimbus",
				scope: "project",
			}),
		).toMatch(/^Remembered in projects\/acme-web\//);
		await run(tools, "write_memory", {
			text: "Prefers short answers",
			scope: "personal",
		});
		expect(fs.existsSync(path.join(memoryDir, "projects/acme-web"))).toBe(true);
		const log = execFileSync("git", ["log", "--format=%s"], {
			cwd: memoryDir,
			encoding: "utf8",
		});
		expect(log).toContain("Remember The staging database is called nimbus");
		expect(log).toContain("Remember Prefers short answers");

		const fresh = await port()(ownerOf("22222222-2222-4222-8222-222222222222"));
		const attached = await fresh?.attach(
			[{ role: "user", content: "which database is staging?" }],
			[{ kind: "userMessage", id: "a", text: "which database is staging?" }],
			async () => {
				throw new Error("no workspace");
			},
		);
		const text = JSON.stringify(attached?.messages[0].content);
		expect(text).toContain("The staging database is called nimbus");
		expect(text).toContain("Prefers short answers");
		expect(fetchSpy).not.toHaveBeenCalled();
		fetchSpy.mockRestore();
	});

	it("is off when the person turned memory off", async () => {
		expect(localMemoryEnabled(memoryDir)).toBe(true);
		saveLocalMemoryEnabled(memoryDir, false);
		expect(localMemoryEnabled(memoryDir)).toBe(false);
		expect(
			await port()(ownerOf("33333333-3333-4333-8333-333333333333")),
		).toBeNull();
		saveLocalMemoryEnabled(memoryDir, true);
		expect(
			await port()(ownerOf("33333333-3333-4333-8333-333333333333")),
		).not.toBeNull();
	});

	it("a chat with no folder keeps personal notes only", async () => {
		const none = deviceMemoryPort({
			memoryDir,
			folder: async () => null,
		}) as unknown as ReturnType<typeof port>;
		const memory = await none(ownerOf("44444444-4444-4444-8444-444444444444"));
		expect(
			await run(memory?.tools ?? {}, "write_memory", {
				text: "Uses vim",
				scope: "project",
			}),
		).toMatch(/^Not saved: .*no project/i);
	});
});
