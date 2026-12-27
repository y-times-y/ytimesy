import {
	CircleCheck,
	CircleDot,
	CircleX,
	ExternalLink,
	GitMerge,
	GitPullRequest,
	type LucideIcon,
	MessageCircleQuestion,
} from "lucide-react";
import {
	type CSSProperties,
	createContext,
	type ReactNode,
	useContext,
} from "react";
import { chatAddress } from "#/domain/chat-address";
import { threadColor } from "#/domain/thread-color";
import type { ThreadDirectory } from "#/domain/thread-label";
import { ThreadMark } from "../workspace/thread-mark";
import {
	type EventKind,
	type IssueReference,
	type PullRequestReference,
	referenceKey,
	threadReference,
} from "./agent-references";
import { type ReferenceRepository, useReferenceKind } from "./reference-kind";

/**
 * What the workspace tells the chips: the project's repository (a bare
 * `#12` is its), the open pull requests it lists, and its threads' labels.
 * Without it a chip still works and opens GitHub.
 */
export type ReferenceContextValue = {
	readonly defaultRepository?: string | null;
	/** Lowercase "owner/repo#12" keys of the project's pull requests. */
	readonly pullRequests?: ReadonlySet<string>;
	/** Lowercase "owner/repo" to the ids a type lookup needs, for the project's repositories. */
	readonly repositories?: ReadonlyMap<string, ReferenceRepository>;
	readonly threads?: ThreadDirectory;
};
export const ReferenceContext = createContext<ReferenceContextValue | null>(
	null,
);

/** Fired by a pull request or issue chip; a listener that opens it in the app sets `handled`. */
export const OPEN_REFERENCE_EVENT = "ytimesy:open-reference";
export type OpenReferenceDetail = {
	/** "number": a bare `#12` whose type the workspace looks up. */
	readonly kind: "pull-request" | "issue" | "number";
	readonly owner: string;
	readonly repo: string;
	readonly number: number;
	handled: boolean;
};

/** A pull request or issue chip opens in the app when the workspace takes it, else on GitHub. */
function openReferenceInApp(event: MouseEvent) {
	if (
		event.defaultPrevented ||
		event.button !== 0 ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey ||
		!(event.target instanceof Element)
	)
		return;
	const chip = event.target.closest(
		'a[data-reference="pull-request"], a[data-reference="issue"], a[data-reference="number"]',
	);
	const match = /^([^/\s]+)\/([^#\s]+)#(\d+)$/.exec(
		chip?.getAttribute("data-ref") ?? "",
	);
	if (!chip || !match) return;
	const detail: OpenReferenceDetail = {
		kind:
			chip.getAttribute("data-reference") === "issue"
				? "issue"
				: chip.getAttribute("data-reference") === "number"
					? "number"
					: "pull-request",
		owner: match[1] ?? "",
		repo: match[2] ?? "",
		number: Number(match[3]),
		handled: false,
	};
	window.dispatchEvent(new CustomEvent(OPEN_REFERENCE_EVENT, { detail }));
	if (detail.handled) event.preventDefault();
}

/**
 * Opens a thread chip's chat on this page the way Back and Forward do: the
 * address names it and the workspace opens the chat the address names (its
 * popstate listener). One listener on the document serves every chip, the
 * ones React draws and those in a settled reply's server HTML alike. A
 * modified click keeps the link's own behaviour (a new tab).
 */
function openThreadInPlace(event: MouseEvent) {
	if (
		event.defaultPrevented ||
		event.button !== 0 ||
		event.metaKey ||
		event.ctrlKey ||
		event.shiftKey ||
		event.altKey ||
		!(event.target instanceof Element)
	)
		return;
	const chip = event.target.closest('a[data-reference="thread"]');
	const id = threadReference(chip?.getAttribute("href") ?? undefined);
	if (!id) return;
	event.preventDefault();
	window.history.pushState(
		window.history.state,
		"",
		chatAddress(window.location, id),
	);
	window.dispatchEvent(
		new PopStateEvent("popstate", { state: window.history.state }),
	);
}

if (typeof document !== "undefined") {
	document.addEventListener("click", openThreadInPlace);
	document.addEventListener("click", openReferenceInApp);
}

/** The plain text of a chip's title (a string, or the strings of a reply's link text); "" when it has none. */
export function titleText(node: ReactNode): string {
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(titleText).join("");
	return "";
}

/** A thread of this project, by its title and its short label; opens it. */
export function ThreadChip({
	id,
	title,
	label,
	threadNumber,
}: {
	id: string;
	title: ReactNode;
	/** The thread's number: its Y takes the thread's colour (thread-color.ts). */
	threadNumber?: number | null;
	/** "ytimesy-12": the thread's name in the project. */
	label?: string;
}) {
	// The title may be cut to fit a narrow bubble: the whole of it is the tooltip.
	const full = titleText(title);
	return (
		<a
			className="reference-chip"
			data-reference="thread"
			href={`/thread/${id}`}
			title={[label, full].filter(Boolean).join(" · ") || undefined}
			style={
				{ "--thread-color": threadColor({ id, threadNumber }) } as CSSProperties
			}
		>
			<ThreadMark size={13} />
			{label ? (
				<span className="reference-chip-id" data-thread-label>
					{label}
				</span>
			) : null}
			<span className="reference-chip-label">{title}</span>
		</a>
	);
}

/** `#123` when the number is the project's own repository's, else `repo#123`. */
function numberLabel(
	ref: { owner: string; repo: string; number: number },
	defaultRepository: string | null | undefined,
) {
	const own =
		defaultRepository?.toLowerCase() ===
		`${ref.owner}/${ref.repo}`.toLowerCase();
	return own ? `#${ref.number}` : `${ref.repo}#${ref.number}`;
}

/** The small secondary link on a chip: the same pull request or issue on GitHub. */
function GitHubLink({ url, name }: { url: string; name: string }) {
	return (
		<a
			className="reference-chip-github"
			href={url}
			target="_blank"
			rel="noopener noreferrer"
			title="Open on GitHub"
			aria-label={`Open ${name} on GitHub`}
		>
			<ExternalLink aria-hidden size={11} strokeWidth={2} />
		</a>
	);
}

/**
 * A pull request as a chip: the PR icon and `#123` (or the reply's own
 * label). A click opens it in the app's pull request view when the workspace
 * knows the repository (OPEN_REFERENCE_EVENT), else on GitHub; the small
 * link after it always opens GitHub.
 */
export function PullRequestChip({
	pullRequest,
	label,
}: {
	pullRequest: PullRequestReference;
	label?: ReactNode;
}) {
	const context = useContext(ReferenceContext);
	const name = `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number}`;
	return (
		<span className="reference-chip-group">
			<a
				className="reference-chip"
				data-reference="pull-request"
				data-ref={name}
				href={pullRequest.url}
				title={`${name} · open pull request`}
				target="_blank"
				rel="noopener noreferrer"
			>
				<GitPullRequest
					className="reference-chip-icon"
					aria-hidden
					size={13}
					strokeWidth={2}
				/>
				<span className="reference-chip-label">
					{label ?? numberLabel(pullRequest, context?.defaultRepository)}
				</span>
			</a>
			<GitHubLink url={pullRequest.url} name={name} />
		</span>
	);
}

/** An issue as a chip (issue icon, `#12`) that opens the Issues view, or GitHub when the repository is not the project's. */
export function IssueChip({
	issue,
	label,
}: {
	issue: IssueReference;
	label?: ReactNode;
}) {
	const context = useContext(ReferenceContext);
	const display = `${issue.owner}/${issue.repo}#${issue.number}`;
	return (
		<span className="reference-chip-group">
			<a
				className="reference-chip"
				data-reference="issue"
				data-ref={display}
				href={issue.url}
				title={`${display} · open issue`}
				target="_blank"
				rel="noopener noreferrer"
			>
				<CircleDot
					className="reference-chip-icon"
					aria-hidden
					size={13}
					strokeWidth={2}
				/>
				<span className="reference-chip-label">
					{label ?? numberLabel(issue, context?.defaultRepository)}
				</span>
			</a>
			<GitHubLink url={issue.url} name={display} />
		</span>
	);
}

/**
 * A bare `#12` (or `owner/repo#12`): an issue or a pull request, GitHub
 * does not say which from the number. A pull request the project lists is
 * known at once; any other number in the project's repositories is looked up
 * once (reference-kind.ts). Until then, and for a repository the workspace
 * cannot read, the chip is neutral: the number with no issue or PR icon.
 */
export function NumberChip({
	number,
	label,
}: {
	number: IssueReference;
	label?: ReactNode;
}) {
	const context = useContext(ReferenceContext);
	const key = referenceKey(number);
	if (context?.pullRequests?.has(key))
		return (
			<PullRequestChip
				pullRequest={{
					...number,
					url: `https://github.com/${number.owner}/${number.repo}/pull/${number.number}`,
				}}
				label={label}
			/>
		);
	const repository = context?.repositories?.get(
		`${number.owner}/${number.repo}`.toLowerCase(),
	);
	return repository ? (
		<LookedUpChip number={number} repository={repository} label={label} />
	) : (
		<NeutralNumberChip number={number} label={label} />
	);
}

function LookedUpChip({
	number,
	repository,
	label,
}: {
	number: IssueReference;
	repository: ReferenceRepository;
	label?: ReactNode;
}) {
	const kind = useReferenceKind(
		referenceKey(number),
		repository,
		number.number,
	);
	if (kind === "pull-request")
		return (
			<PullRequestChip
				pullRequest={{
					...number,
					url: `https://github.com/${number.owner}/${number.repo}/pull/${number.number}`,
				}}
				label={label}
			/>
		);
	if (kind === "issue") return <IssueChip issue={number} label={label} />;
	return <NeutralNumberChip number={number} label={label} />;
}

/** A number not yet known to be an issue or a pull request: no icon; a click opens it in the app once its type is read, else GitHub. */
function NeutralNumberChip({
	number,
	label,
}: {
	number: IssueReference;
	label?: ReactNode;
}) {
	const context = useContext(ReferenceContext);
	const name = `${number.owner}/${number.repo}#${number.number}`;
	return (
		<span className="reference-chip-group">
			<a
				className="reference-chip"
				data-reference="number"
				data-ref={name}
				href={number.url}
				title={name}
				target="_blank"
				rel="noopener noreferrer"
			>
				<span className="reference-chip-label">
					{label ?? numberLabel(number, context?.defaultRepository)}
				</span>
			</a>
			<GitHubLink url={number.url} name={name} />
		</span>
	);
}

const EVENT_ICONS: Record<EventKind, LucideIcon> = {
	finished: CircleCheck,
	// The same mark as the question card and the sidebar; a circle with a dot is an issue.
	"needs-you": MessageCircleQuestion,
	merged: GitMerge,
	failed: CircleX,
};

/**
 * One quiet centered line for something that happened ("All 3 threads
 * finished"). It never wraps: text past the column ends in an ellipsis and
 * the title holds all of it.
 */
export function EventLine({
	kind,
	title,
	children,
}: {
	kind: EventKind;
	title?: string;
	children: ReactNode;
}) {
	const Icon = EVENT_ICONS[kind];
	return (
		<p className="session-event-line" data-event={kind} title={title}>
			<Icon
				className="session-event-icon"
				aria-hidden
				size={13}
				strokeWidth={2.25}
			/>
			<span className="session-event-text">{children}</span>
		</p>
	);
}

/**
 * A paragraph about one thread's status ("Fix sign-up form needs you:
 * merge web#8"), left-aligned prose with a small status icon in front.
 */
export function StatusParagraph({
	kind,
	children,
}: {
	kind: EventKind;
	children: ReactNode;
}) {
	const Icon = EVENT_ICONS[kind];
	return (
		<p className="session-status-paragraph" data-event={kind}>
			<Icon
				className="session-event-icon session-status-icon"
				aria-hidden
				size={13}
				strokeWidth={2.25}
			/>
			{children}
		</p>
	);
}
