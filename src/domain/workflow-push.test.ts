import { describe, expect, it } from "vitest";
import {
	countWorkflowPaths,
	isGithubWorkflowRefusal,
	workflowPushBranchEligible,
	workflowPushEnabled,
} from "./workflow-push";

describe("countWorkflowPaths", () => {
	it("counts only files under .github/workflows/", () => {
		expect(
			countWorkflowPaths([
				"src/app.ts",
				".github/workflows/x.yml",
				".github/workflows/nested/y.yaml",
				".github/dependabot.yml",
				"docs/.github/workflows/z.yml",
			]),
		).toBe(2);
		expect(countWorkflowPaths(["README.md"])).toBe(0);
	});
});

describe("workflowPushEnabled", () => {
	it("is on by default and off only when the flag says so", () => {
		expect(workflowPushEnabled({})).toBe(true);
		expect(workflowPushEnabled({ YTIMESY_ALLOW_WORKFLOW_PUSH: "1" })).toBe(
			true,
		);
		for (const off of ["0", "false", "off", "no", " OFF "])
			expect(workflowPushEnabled({ YTIMESY_ALLOW_WORKFLOW_PUSH: off })).toBe(
				false,
			);
	});
});

describe("workflowPushBranchEligible", () => {
	it("allows a branch other than the default one, never the default branch", () => {
		expect(
			workflowPushBranchEligible({
				branch: "ytimesy/x",
				defaultBranch: "main",
			}),
		).toBe(true);
		expect(
			workflowPushBranchEligible({ branch: "main", defaultBranch: "main" }),
		).toBe(false);
		expect(
			workflowPushBranchEligible({ branch: "Main", defaultBranch: "main" }),
		).toBe(false);
		expect(
			workflowPushBranchEligible({ branch: "", defaultBranch: "main" }),
		).toBe(false);
		// An unknown default branch is never assumed safe.
		expect(
			workflowPushBranchEligible({ branch: "feature", defaultBranch: "" }),
		).toBe(false);
	});
});

describe("isGithubWorkflowRefusal", () => {
	it("recognises GitHub's refusal for a missing workflows permission", () => {
		expect(
			isGithubWorkflowRefusal(
				"ng refs/heads/x refusing to allow a GitHub App to create or update workflow `.github/workflows/desktop.yml` without `workflows` permission",
			),
		).toBe(true);
		expect(isGithubWorkflowRefusal("ng refs/heads/x non-fast-forward")).toBe(
			false,
		);
	});
});
