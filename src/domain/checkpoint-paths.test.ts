import { describe, expect, it } from "vitest";
import {
	checkpointForProvider,
	checkpointRepositoryPaths,
} from "./checkpoint-paths";

const repositories = [{ fullName: "owner/app" }, { fullName: "owner/docs" }];

describe("checkpointRepositoryPaths", () => {
	it("captures where each repository lives: /home/ubuntu on Freestyle, /workspace for the EC2 primary", () => {
		expect(
			checkpointRepositoryPaths(repositories, "owner/app", "freestyle"),
		).toEqual(["/home/ubuntu/app", "/home/ubuntu/docs"]);
		// The 2026-11-30 failure: EC2 chats were captured at /home/ubuntu/app.
		expect(checkpointRepositoryPaths(repositories, "owner/app", "ec2")).toEqual(
			["/workspace", "/home/agent/docs"],
		);
	});
});

describe("checkpointForProvider", () => {
	const captured = JSON.stringify({
		repositories: [
			{ path: "/workspace", branch: "chat", bundle: "b1" },
			{ path: "/home/agent/docs", branch: "main", bundle: "b2" },
		],
		native: {},
	});

	it("moves an EC2 capture onto a Freestyle copy's directories, keeping the rest", () => {
		const moved = JSON.parse(
			checkpointForProvider(captured, repositories, "owner/app", "freestyle"),
		);
		expect(moved.repositories).toEqual([
			{ path: "/home/ubuntu/app", branch: "chat", bundle: "b1" },
			{ path: "/home/ubuntu/docs", branch: "main", bundle: "b2" },
		]);
		expect(moved.native).toEqual({});
	});

	it("keeps a Freestyle capture where it is, and leaves an unknown path for the restore to refuse", () => {
		const freestyle = JSON.stringify({
			repositories: [{ path: "/home/ubuntu/app" }, { path: "/etc" }],
		});
		expect(
			JSON.parse(
				checkpointForProvider(
					freestyle,
					repositories,
					"owner/app",
					"freestyle",
				),
			).repositories,
		).toEqual([{ path: "/home/ubuntu/app" }, { path: "/etc" }]);
	});
});
