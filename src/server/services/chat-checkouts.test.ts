import { expect, it } from "vitest";
import type { Project } from "#/domain/projects";
import { chatCheckouts } from "./chat-checkouts";

const repo = (fullName: string, repositoryId: number) => ({
	fullName,
	repositoryId,
	installationId: 2,
	branch: "main",
});
const project = {
	...repo("owner/app", 1),
	repositories: [repo("owner/app", 1), repo("owner/lib", 2)],
} as unknown as Project;
const at = async (
	note: string | null,
	provider?: "ec2" | "freestyle",
	home = "/home/someone",
) =>
	(
		await chatCheckouts(
			{
				readTextFile: async () => note,
				exec: async () => ({ exitCode: 0, stdout: home, stderr: "" }),
			},
			"vm",
			project,
			provider,
		)
	).map(({ directory }) => directory);

it("takes the first repository's folder from the machine's own note", async () => {
	// A workspace host has the others in its home folder, which it says itself.
	expect(await at("/workspace\n")).toEqual(["/workspace", "/home/someone/lib"]);
	expect(await at("/home/dev/app\n")).toEqual([
		"/home/dev/app",
		"/home/dev/lib",
	]);
});

it("without a note, the provider's own place counts", async () => {
	expect(await at(null, "ec2")).toEqual(["/workspace", "/home/someone/lib"]);
	expect(await at(null, "ec2", "")).toEqual(["/workspace", "/home/agent/lib"]);
	expect(await at(null, "freestyle")).toEqual([
		"/home/ubuntu/app",
		"/home/ubuntu/lib",
	]);
	expect(await at(null)).toEqual(["/home/ubuntu/app", "/home/ubuntu/lib"]);
});
