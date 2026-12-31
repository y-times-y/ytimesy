import { describe, expect, it } from "vitest";
import {
	GH_REFUSALS,
	planGithubGraphql,
	planGithubRest,
} from "./github-cli-policy";

const rest = (request: string) => {
	const [method, path] = request.split(" ");
	return planGithubRest(method, path);
};
const graphql = (query: string, variables?: unknown, extra?: object) =>
	planGithubGraphql(JSON.stringify({ query, variables, ...extra }));
const mutation = (name: string, input: unknown, answer = "clientMutationId") =>
	graphql(`mutation M($input:X!){${name}(input:$input){${answer}}}`, { input });
const R = "/repos/acme/app";

describe("what gh may ask over REST", () => {
	it.each([
		`GET ${R}`,
		`GET ${R}/pulls/5`,
		`GET ${R}/pulls/5/files`,
		`GET ${R}/issues/5/comments`,
		`GET ${R}/actions/runs/7/logs`,
		`GET ${R}/actions/runs/7/attempts/2/jobs`,
		`GET ${R}/commits/abc/check-runs`,
		`GET ${R}/commits/abc/status`,
		`GET ${R}/contents/src/secrets/index.ts`,
		`GET ${R}/branches/feat%2Fkeys`,
		`GET ${R}/releases/latest`,
	])("reads with the project's own token: %s", (request) => {
		expect(rest(request)).toEqual({
			kind: "rest",
			repository: { owner: "acme", name: "app" },
			as: "app",
			needsPushSetting: false,
		});
	});

	it.each([
		`POST ${R}/issues`,
		`PATCH ${R}/issues/5`,
		`POST ${R}/issues/5/comments`,
		`DELETE ${R}/issues/5/labels/bug`,
		`POST ${R}/pulls`,
		`PATCH ${R}/pulls/5`,
		`POST ${R}/pulls/5/reviews`,
		`POST ${R}/pulls/5/requested_reviewers`,
		`POST ${R}/actions/runs/7/rerun-failed-jobs`,
		`POST ${R}/actions/jobs/7/rerun`,
	])("changes as the person: %s", (request) => {
		expect(rest(request)).toMatchObject({
			as: "person",
			needsPushSetting: false,
		});
	});

	it.each([
		`PUT ${R}/pulls/5/merge`,
		`PUT ${R}/pulls/5/update-branch`,
		`POST ${R}/actions/workflows/deploy.yml/dispatches`,
	])("needs the project's push setting: %s", (request) => {
		expect(rest(request)).toMatchObject({ needsPushSetting: true });
	});

	it.each([
		[`PATCH ${R}`, GH_REFUSALS.settings],
		[`DELETE ${R}`, GH_REFUSALS.deletion],
		[`GET ${R}/actions/secrets`, GH_REFUSALS.settings],
		[`PUT ${R}/actions/secrets/KEY`, GH_REFUSALS.settings],
		[`GET ${R}/dependabot/secrets`, GH_REFUSALS.settings],
		[`PATCH ${R}/actions/variables/KEY`, GH_REFUSALS.settings],
		[`POST ${R}/hooks`, GH_REFUSALS.settings],
		[`POST ${R}/keys`, GH_REFUSALS.settings],
		[`PUT ${R}/collaborators/eve`, GH_REFUSALS.settings],
		[`GET ${R}/branches/main/protection`, GH_REFUSALS.settings],
		[`PUT ${R}/branches/main/protection`, GH_REFUSALS.settings],
		[`POST ${R}/rulesets`, GH_REFUSALS.settings],
		[`PUT ${R}/environments/prod`, GH_REFUSALS.settings],
		[`POST ${R}/actions/runs/7/pending_deployments`, GH_REFUSALS.settings],
		[`PUT ${R}/contents/.github/workflows/ci.yml`, GH_REFUSALS.contents],
		[`POST ${R}/git/refs`, GH_REFUSALS.contents],
		[`PATCH ${R}/git/refs/heads/main`, GH_REFUSALS.contents],
		[`POST ${R}/merges`, GH_REFUSALS.contents],
		[`POST ${R}/merge-upstream`, GH_REFUSALS.contents],
		[`POST ${R}/releases`, GH_REFUSALS.release],
		[`POST ${R}/git/tags`, GH_REFUSALS.release],
		[`DELETE ${R}/git/refs/heads/old`, GH_REFUSALS.deletion],
		[`DELETE ${R}/issues/comments/9`, GH_REFUSALS.deletion],
		[`DELETE ${R}/actions/runs/7`, GH_REFUSALS.deletion],
		[`POST ${R}/statuses/abc`, GH_REFUSALS.other],
		[`POST ${R}/check-runs`, GH_REFUSALS.other],
		["POST /user/repos", GH_REFUSALS.settings],
		["GET /user/repos", GH_REFUSALS.other],
		["GET /repositories/12/pulls", GH_REFUSALS.other],
		["GET /orgs/acme/members", GH_REFUSALS.other],
		["GET /gists", GH_REFUSALS.other],
	])("refuses %s", (request, reason) => {
		expect(rest(request)).toEqual({ kind: "refused", reason });
	});

	it.each([
		`GET ${R}/pulls/../../other/pulls`,
		`GET ${R}/contents/%2e%2e/%2e%2e/other`,
		`GET ${R}/contents/%252e%252e%252fother`,
		`GET ${R}/contents/..%5cother`,
		"GET /repos/acme/app%2f..%2fother/pulls",
		`GET ${R}//hooks`,
		`GET ${R}/contents/%E0%A4%A`,
	])("refuses a path that climbs or cannot be read: %s", (request) => {
		expect(rest(request).kind).toBe("refused");
	});
});

describe("what gh may ask over GraphQL", () => {
	it("names every repository a query starts from, aliases, defaults and inline values too", () => {
		expect(
			graphql(
				`query($o:String!="acme",$n:String!){a:repository(owner:$o,name:$n){id} b:repository(owner:"acme",name:"other"){id}}`,
				{ n: "app" },
			),
		).toMatchObject({
			operation: "query",
			repositories: [
				{ owner: "acme", name: "app" },
				{ owner: "acme", name: "other" },
			],
		});
	});

	it("answers who am I as the person, and nothing that leads on from there", () => {
		expect(graphql("{viewer{login}}")).toMatchObject({ viewerOnly: true });
		expect(
			graphql("{viewer{login repositories(first:9){nodes{name}}}}"),
		).toMatchObject({ viewerOnly: false });
		expect(graphql("{viewer{...V}} fragment V on User{login}")).toMatchObject({
			viewerOnly: false,
		});
	});

	it("names what each change touches", () => {
		expect(mutation("addComment", { subjectId: "PR_1", body: "hi" })).toEqual({
			kind: "graphql",
			operation: "mutation",
			nodeIds: ["PR_1"],
			needsPushSetting: false,
		});
		expect(
			graphql(
				`mutation{closePullRequest(input:{pullRequestId:"PR_2"}){pullRequest{id}}}`,
			),
		).toMatchObject({ nodeIds: ["PR_2"] });
		expect(
			mutation("createPullRequest", {
				repositoryId: "R_1",
				headRepositoryId: "R_2",
			}),
		).toMatchObject({ nodeIds: ["R_1", "R_2"] });
	});

	it.each([
		"mergePullRequest",
		"enablePullRequestAutoMerge",
		"updatePullRequestBranch",
	])("%s needs the project's push setting", (name) => {
		expect(mutation(name, { pullRequestId: "PR_1" })).toMatchObject({
			needsPushSetting: true,
		});
	});

	it.each([
		["deleteRef", GH_REFUSALS.deletion],
		["deleteIssue", GH_REFUSALS.deletion],
		["createRef", GH_REFUSALS.contents],
		["updateRefs", GH_REFUSALS.contents],
		["createCommitOnBranch", GH_REFUSALS.contents],
		["mergeBranch", GH_REFUSALS.contents],
		["updateRepository", GH_REFUSALS.settings],
		["createBranchProtectionRule", GH_REFUSALS.settings],
		["transferIssue", GH_REFUSALS.other],
		["constructor", GH_REFUSALS.other],
		["__proto__", GH_REFUSALS.other],
	])("refuses %s", (name, reason) => {
		expect(mutation(name, { id: "X" })).toEqual({ kind: "refused", reason });
	});

	it.each([
		["not JSON", "{"],
		["no query", "{}"],
		["a batch", "[]"],
		[
			"a stored query",
			JSON.stringify({ query: "{viewer{login}}", extensions: {} }),
		],
		["a syntax error", JSON.stringify({ query: "{viewer{" })],
		[
			"two operations",
			JSON.stringify({
				query: "query A{viewer{login}} mutation B{x}",
				operationName: "B",
			}),
		],
		[
			"another operation's name",
			JSON.stringify({ query: "query A{viewer{login}}", operationName: "B" }),
		],
		["a subscription", JSON.stringify({ query: "subscription{x}" })],
		[
			"a fragment at the root",
			JSON.stringify({
				query:
					'query{...F} fragment F on Query{repository(owner:"a",name:"b"){id}}',
			}),
		],
		[
			"an unknown root",
			JSON.stringify({ query: '{enterprise(slug:"a"){id}}' }),
		],
		[
			"a repository without a name",
			JSON.stringify({
				query: 'query($n:String!){repository(owner:"a",name:$n){id}}',
			}),
		],
		[
			"an argument given twice",
			JSON.stringify({
				query: '{repository(owner:"a",name:"b",name:"c"){id}}',
			}),
		],
	])("refuses %s", (_name, body) => {
		expect(planGithubGraphql(body)).toEqual({
			kind: "refused",
			reason: GH_REFUSALS.graphql,
		});
	});

	it("refuses a change that names nothing, names its target twice or reads on from its answer", () => {
		for (const plan of [
			mutation("closeIssue", {}),
			mutation("closeIssue", { issueId: ["I_1"] }),
			mutation("closeIssue", "I_1"),
			graphql(
				`mutation{closeIssue(input:{issueId:"I_1",issueId:"I_2"}){clientMutationId}}`,
			),
			mutation(
				"closeIssue",
				{ issueId: "I_1" },
				"issue{repository{owner{login}}}",
			),
			graphql(
				`mutation{closeIssue(input:{issueId:"I_1"}){issue{...F}}} fragment F on Issue{author{login}}`,
			),
		])
			expect(plan).toEqual({ kind: "refused", reason: GH_REFUSALS.graphql });
	});

	it("keeps an issue off the person's project boards", () => {
		const input = { repositoryId: "R_1", title: "t" };
		expect(mutation("createIssue", { ...input, projectIds: [] }).kind).toBe(
			"graphql",
		);
		expect(
			mutation("createIssue", { ...input, projectV2Ids: ["P_1"] }),
		).toEqual({ kind: "refused", reason: GH_REFUSALS.other });
	});
});
