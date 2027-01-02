import { expect, it, vi } from "vitest";
import { locateRepository } from "./github";

const choice = (installationId: number, fullName: string) => ({
	installationId,
	repositoryId: 10,
	fullName,
	defaultBranch: "main",
});
const refused = () =>
	new Response("Repository access is unavailable.", { status: 403 });

it("asks only the saved installation while it has the repository", async () => {
	const list = vi.fn();
	expect(
		await locateRepository("t", 1, 10, async () => choice(1, "me/site"), list),
	).toMatchObject({ fullName: "me/site" });
	expect(list).not.toHaveBeenCalled();
});

it("finds a repository moved to another owner by its id", async () => {
	const find = async () => {
		throw refused();
	};
	expect(
		await locateRepository("t", 1, 10, find, async () => [
			{ ...choice(2, "team/other"), repositoryId: 11 },
			choice(7, "team/web"),
		]),
	).toMatchObject({ installationId: 7, fullName: "team/web" });
});

it("keeps the refusal when the repository is gone, and any other failure", async () => {
	const gone = refused();
	await expect(
		locateRepository(
			"t",
			1,
			10,
			async () => {
				throw gone;
			},
			async () => [],
		),
	).rejects.toBe(gone);
	const list = vi.fn();
	const down = new Error("GitHub is down");
	await expect(
		locateRepository(
			"t",
			1,
			10,
			async () => {
				throw down;
			},
			list,
		),
	).rejects.toBe(down);
	await expect(
		locateRepository(
			"ghs_x",
			1,
			10,
			async () => {
				throw gone;
			},
			list,
		),
	).rejects.toBe(gone);
	expect(list).not.toHaveBeenCalled();
});
