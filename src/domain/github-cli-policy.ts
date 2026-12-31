import {
	type DocumentNode,
	type FieldNode,
	Kind,
	type OperationDefinitionNode,
	parse,
	valueFromASTUntyped,
	visit,
} from "graphql";

/**
 * What `gh` in a cloud chat may ask GitHub, decided at the edge from the
 * request itself (docs/github-collaboration.md). Everything is refused
 * unless listed here. A plan says which repositories the request names, what
 * it needs, and whose permission it uses; the edge checks the repositories.
 */
export type RepositoryName = { owner: string; name: string };

export type GithubCliPlan =
	| { kind: "refused"; reason: string }
	| {
			kind: "rest";
			/** Null: a request about no repository (who am I, a search). */
			repository: RepositoryName | null;
			/** "app": reads, with a token GitHub limits to the project's repositories. "person": as the person. */
			as: "person" | "app";
			/** Lands on a branch or starts a workflow: only when the project allows pushes without asking. */
			needsPushSetting: boolean;
	  }
	| {
			kind: "graphql";
			operation: "query";
			repositories: RepositoryName[];
			/** Only asks who the person is, so it is answered as the person. */
			viewerOnly: boolean;
			nodeIds: string[];
	  }
	| {
			kind: "graphql";
			operation: "mutation";
			/** Everything it changes; each must belong to the project. */
			nodeIds: string[];
			needsPushSetting: boolean;
	  };

const refused = (reason: string) => ({ kind: "refused", reason }) as const;

export const GH_REFUSALS = {
	host: "gh in this chat reaches github.com's API only.",
	repository: (repo: string) =>
		`${repo} is not one of this project's repositories; gh works only with those here.`,
	other:
		"gh in this chat covers this project's pull requests, issues, checks and workflow runs; the user can do this on github.com.",
	settings:
		"Repository settings, secrets, webhooks, keys, environments and collaborators are changed by the user on github.com, not from a chat.",
	deletion:
		"Deleting things on GitHub is left to the user, because it cannot be undone.",
	release:
		"Releases and tags are published by the user, because this chat may only push branches.",
	contents:
		"Files, commits and branches change through git here: commit and `git push` your branch.",
	push: 'This changes a branch or starts a workflow, so it needs the user\'s approval. To land work on the default branch, merge it locally, `git push`, then call request_push_approval; or ask the user to do it in the pull request panel. "Allow pushes without asking" in project settings lifts this.',
	reader:
		"This subagent only reads; its parent can make this change on GitHub.",
	graphql:
		"This GraphQL request could not be limited to the project's repositories, so it was not sent.",
} as const;

const number = "\\d+";
const PERSON_WRITES: readonly (readonly [string, string])[] = [
	["POST", "issues"],
	["PATCH", `issues/${number}`],
	["POST", `issues/${number}/comments`],
	["PATCH", `issues/comments/${number}`],
	["POST|PUT|DELETE", `issues/${number}/labels`],
	["DELETE", `issues/${number}/labels/[^/]+`],
	["POST|DELETE", `issues/${number}/assignees`],
	["POST", "pulls"],
	["PATCH", `pulls/${number}`],
	["POST", `pulls/${number}/comments`],
	["POST", `pulls/${number}/comments/${number}/replies`],
	["PATCH", `pulls/comments/${number}`],
	["POST", `pulls/${number}/reviews`],
	["PUT", `pulls/${number}/reviews/${number}`],
	["POST", `pulls/${number}/reviews/${number}/events`],
	["POST|DELETE", `pulls/${number}/requested_reviewers`],
	["POST", "labels"],
	["PATCH", "labels/[^/]+"],
	["POST", "milestones"],
	["PATCH", `milestones/${number}`],
	["POST", `actions/runs/${number}/(rerun|rerun-failed-jobs|cancel)`],
	["POST", `actions/jobs/${number}/rerun`],
];
/** These land commits or start workflows; the project's push setting decides. */
const PUSH_WRITES: readonly (readonly [string, string])[] = [
	["PUT", `pulls/${number}/(merge|update-branch)`],
	["POST", "actions/workflows/[^/]+/dispatches"],
];
const READS =
	/^(pulls|issues|labels|milestones|assignees|commits|compare|branches|contents|readme|languages|contributors|topics|git|check-runs|check-suites|releases|tags|comments|zipball|tarball|actions\/(runs|jobs|workflows|artifacts))(\/|$)/;
const SETTINGS =
	/(^|\/)(secrets|variables|hooks|keys|collaborators|invitations|environments|protection|rulesets|rules|permissions|pages|autolinks|automated-security-fixes|vulnerability-alerts|transfer|runners|pending_deployments|approvals)(\/|$)/;

const matches = (
	rules: readonly (readonly [string, string])[],
	method: string,
	path: string,
) =>
	rules.some(
		([methods, pattern]) =>
			methods.split("|").includes(method) &&
			new RegExp(`^${pattern}$`).test(path),
	);

/** A path whose segments, however encoded, cannot climb out of the repository. */
function plainPath(path: string) {
	let decoded = path;
	for (let pass = 0; pass < 3; pass++) {
		try {
			const next = decodeURIComponent(decoded);
			if (next === decoded) break;
			decoded = next;
		} catch {
			return false;
		}
	}
	return (
		!/[\0\\]/.test(decoded) &&
		!decoded.split("/").some((part) => part === ".." || part === ".") &&
		!path.includes("//")
	);
}

export function planGithubRest(method: string, path: string): GithubCliPlan {
	if (!plainPath(path)) return refused(GH_REFUSALS.other);
	const rest = {
		kind: "rest",
		repository: null,
		as: "person",
		needsPushSetting: false,
	} as const;
	const read = method === "GET" || method === "HEAD";
	const match = /^\/repos\/([^/%]+)\/([^/%]+)(?:\/(.*))?$/.exec(path);
	if (!match) {
		if (read && /^\/(user|rate_limit|meta)?$/.test(path)) return rest;
		if (
			read &&
			/^\/search\/(issues|commits|code|labels|repositories)$/.test(path)
		)
			return { ...rest, as: "app" };
		return refused(
			/^\/(orgs|user|repositories|app|applications)\b/.test(path) && !read
				? GH_REFUSALS.settings
				: GH_REFUSALS.other,
		);
	}
	const repository = { owner: match[1], name: match[2] };
	const inside = (match[3] ?? "").replace(/\/$/, "");
	if (
		SETTINGS.test(inside) &&
		!/^(contents|branches|labels|compare|commits|git)\//.test(inside)
	)
		return refused(GH_REFUSALS.settings);
	if (/^branches\/.*\/protection(\/|$)/.test(inside))
		return refused(GH_REFUSALS.settings);
	if (read)
		return inside === "" || READS.test(inside)
			? { ...rest, as: "app", repository }
			: refused(GH_REFUSALS.other);
	if (matches(PERSON_WRITES, method, inside)) return { ...rest, repository };
	if (matches(PUSH_WRITES, method, inside))
		return { ...rest, repository, needsPushSetting: true };
	if (method === "DELETE") return refused(GH_REFUSALS.deletion);
	if (/^releases(\/|$)|^git\/tags/.test(inside))
		return refused(GH_REFUSALS.release);
	if (/^(git|contents|merges|branches|merge-upstream)(\/|$)/.test(inside))
		return refused(GH_REFUSALS.contents);
	return refused(inside === "" ? GH_REFUSALS.settings : GH_REFUSALS.other);
}

/** Each allowed mutation and the input fields naming what it changes. */
const MUTATIONS: Readonly<Record<string, readonly string[]>> = {
	addComment: ["subjectId"],
	updateIssueComment: ["id"],
	createIssue: ["repositoryId", "parentIssueId"],
	updateIssue: ["id"],
	closeIssue: ["issueId", "duplicateIssueId"],
	reopenIssue: ["issueId"],
	createPullRequest: ["repositoryId", "headRepositoryId"],
	updatePullRequest: ["pullRequestId"],
	closePullRequest: ["pullRequestId"],
	reopenPullRequest: ["pullRequestId"],
	markPullRequestReadyForReview: ["pullRequestId"],
	convertPullRequestToDraft: ["pullRequestId"],
	disablePullRequestAutoMerge: ["pullRequestId"],
	requestReviews: ["pullRequestId"],
	requestReviewsByLogin: ["pullRequestId"],
	addPullRequestReview: ["pullRequestId"],
	submitPullRequestReview: ["pullRequestId", "pullRequestReviewId"],
	addPullRequestReviewThread: ["pullRequestId", "pullRequestReviewId"],
	addPullRequestReviewThreadReply: [
		"pullRequestReviewThreadId",
		"pullRequestReviewId",
	],
	updatePullRequestReviewComment: ["pullRequestReviewCommentId"],
	resolveReviewThread: ["threadId"],
	unresolveReviewThread: ["threadId"],
	addLabelsToLabelable: ["labelableId"],
	removeLabelsFromLabelable: ["labelableId"],
	addAssigneesToAssignable: ["assignableId"],
	removeAssigneesFromAssignable: ["assignableId"],
	replaceActorsForAssignable: ["assignableId"],
};
const PUSH_MUTATIONS: Readonly<Record<string, readonly string[]>> = {
	mergePullRequest: ["pullRequestId"],
	enablePullRequestAutoMerge: ["pullRequestId"],
	enqueuePullRequest: ["pullRequestId"],
	updatePullRequestBranch: ["pullRequestId"],
};
/**
 * A mutation runs with the person's own permission, which reaches further
 * than the project, so it may read back only what it changed: nothing here
 * leads on to an account or another repository.
 */
const MUTATION_ANSWERS = new Set(
	"__typename id databaseId url number title body state isDraft isResolved name color description createdAt updatedAt clientMutationId pullRequest issue comment commentEdge node subject label labelable assignable pullRequestReview pullRequestReviewThread pullRequestReviewComment thread".split(
		" ",
	),
);
const QUERY_ROOTS = new Set([
	"repository",
	"viewer",
	"node",
	"nodes",
	"search",
	"rateLimit",
	"user",
	"organization",
	"repositoryOwner",
	"__type",
	"__schema",
	"__typename",
]);
const VIEWER_FIELDS = new Set([
	"__typename",
	"id",
	"databaseId",
	"login",
	"name",
	"url",
]);

type Values = Record<string, unknown>;

function argumentsOf(field: FieldNode, variables: Values): Values {
	return Object.fromEntries(
		(field.arguments ?? []).map((argument) => [
			argument.name.value,
			valueFromASTUntyped(argument.value, variables as never),
		]),
	);
}

/** A query or mutation as sent: `{ query, variables, operationName }`. */
export function planGithubGraphql(body: string): GithubCliPlan {
	let document: DocumentNode;
	let sent: Values;
	let operationName: unknown;
	try {
		const request = JSON.parse(body) as Values;
		if (
			!request ||
			typeof request !== "object" ||
			typeof request.query !== "string"
		)
			return refused(GH_REFUSALS.graphql);
		if (
			Object.keys(request).some(
				(key) => !["query", "variables", "operationName"].includes(key),
			)
		)
			return refused(GH_REFUSALS.graphql);
		document = parse(request.query, { maxTokens: 20_000 });
		if (
			request.variables !== undefined &&
			request.variables !== null &&
			(typeof request.variables !== "object" ||
				Array.isArray(request.variables))
		)
			return refused(GH_REFUSALS.graphql);
		sent = (request.variables ?? {}) as Values;
		operationName = request.operationName;
	} catch {
		return refused(GH_REFUSALS.graphql);
	}
	const operations = document.definitions.filter(
		(node): node is OperationDefinitionNode =>
			node.kind === Kind.OPERATION_DEFINITION,
	);
	// One operation, so what is checked is what runs.
	const [operation] = operations;
	if (
		operations.length !== 1 ||
		operation.operation === "subscription" ||
		document.definitions.some(
			(node) =>
				node.kind !== Kind.OPERATION_DEFINITION &&
				node.kind !== Kind.FRAGMENT_DEFINITION,
		) ||
		(operationName && operationName !== operation.name?.value)
	)
		return refused(GH_REFUSALS.graphql);
	if (repeatsAName(document)) return refused(GH_REFUSALS.graphql);
	const variables: Values = { ...sent };
	for (const definition of operation.variableDefinitions ?? [])
		if (
			definition.defaultValue &&
			!Object.hasOwn(variables, definition.variable.name.value)
		)
			variables[definition.variable.name.value] = valueFromASTUntyped(
				definition.defaultValue,
			);
	const roots = operation.selectionSet.selections;
	// Fields only: a fragment at the root could hide one.
	if (!roots.every((node): node is FieldNode => node.kind === Kind.FIELD))
		return refused(GH_REFUSALS.graphql);
	return operation.operation === "mutation"
		? planMutation(document, roots, variables)
		: planQuery(roots, variables);
}

/** A name given twice could be read one way here and another at GitHub. */
function repeatsAName(document: DocumentNode) {
	let repeated = false;
	const unique = (nodes: readonly { name: { value: string } }[] = []) => {
		if (new Set(nodes.map((node) => node.name.value)).size !== nodes.length)
			repeated = true;
	};
	visit(document, {
		Field: (node) => unique(node.arguments),
		ObjectValue: (node) => unique(node.fields),
	});
	return repeated;
}

function planQuery(
	roots: readonly FieldNode[],
	variables: Values,
): GithubCliPlan {
	const repositories: RepositoryName[] = [];
	const nodeIds: string[] = [];
	for (const field of roots) {
		const name = field.name.value;
		if (!QUERY_ROOTS.has(name)) return refused(GH_REFUSALS.graphql);
		const values = argumentsOf(field, variables);
		if (name === "repository") {
			if (typeof values.owner !== "string" || typeof values.name !== "string")
				return refused(GH_REFUSALS.graphql);
			repositories.push({ owner: values.owner, name: values.name });
		}
		if (name === "node" || name === "nodes") {
			const ids = name === "node" ? [values.id] : values.ids;
			if (
				!Array.isArray(ids) ||
				!ids.every((id): id is string => typeof id === "string")
			)
				return refused(GH_REFUSALS.graphql);
			nodeIds.push(...ids);
		}
	}
	return {
		kind: "graphql",
		operation: "query",
		repositories,
		nodeIds,
		viewerOnly: roots.every(
			(field) =>
				field.name.value === "viewer" &&
				field.selectionSet?.selections.every(
					(node) =>
						node.kind === Kind.FIELD && VIEWER_FIELDS.has(node.name.value),
				),
		),
	};
}

function planMutation(
	document: DocumentNode,
	roots: readonly FieldNode[],
	variables: Values,
): GithubCliPlan {
	const nodeIds: string[] = [];
	let needsPushSetting = false;
	for (const field of roots) {
		const name = field.name.value;
		const push = Object.hasOwn(PUSH_MUTATIONS, name);
		if (!push && !Object.hasOwn(MUTATIONS, name))
			return refused(mutationRefusal(name));
		needsPushSetting ||= push;
		const input = argumentsOf(field, variables).input as Values | undefined;
		if (!input || typeof input !== "object" || Array.isArray(input))
			return refused(GH_REFUSALS.graphql);
		// A project board belongs to an account, not to this project's repositories.
		if (
			Object.entries(input).some(
				([key, value]) =>
					/^project/i.test(key) && !(Array.isArray(value) && !value.length),
			)
		)
			return refused(GH_REFUSALS.other);
		const targets = (push ? PUSH_MUTATIONS : MUTATIONS)[name]
			.map((key) => input[key])
			.filter((id) => id !== undefined && id !== null);
		if (
			!targets.length ||
			!targets.every((id): id is string => typeof id === "string" && !!id)
		)
			return refused(GH_REFUSALS.graphql);
		nodeIds.push(...targets);
	}
	const top = new Set<unknown>(roots);
	let leads = false;
	visit(document, {
		Field(node) {
			if (!top.has(node) && !MUTATION_ANSWERS.has(node.name.value))
				leads = true;
		},
	});
	if (leads) return refused(GH_REFUSALS.graphql);
	return {
		kind: "graphql",
		operation: "mutation",
		nodeIds: [...new Set(nodeIds)],
		needsPushSetting,
	};
}

function mutationRefusal(name: string) {
	if (/^delete/i.test(name)) return GH_REFUSALS.deletion;
	if (/Ref$|Refs$|CommitOnBranch|mergeBranch|revertPullRequest/.test(name))
		return GH_REFUSALS.contents;
	if (/Release|Tag/.test(name)) return GH_REFUSALS.release;
	if (
		/Repository|Protection|Ruleset|DeployKey|Environment|Collaborator|Organization|Deployment/.test(
			name,
		)
	)
		return GH_REFUSALS.settings;
	return GH_REFUSALS.other;
}
