import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { ChevronRight, Lock } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, StyleSheet, View } from "react-native";
import { addedProjectBranch, CONNECT_GITHUB_HINT } from "#/domain/add-project";
import { Field } from "@/components/field";
import { Mark } from "@/components/marks";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, Icon, Press, Txt } from "@/components/ui";
import { ApiError, errorMessage, getJson, postJson } from "@/lib/api";
import type { Project } from "@/lib/chats";
import { connectGithub, installGithubApp } from "@/lib/github";
import { haptic } from "@/lib/haptics";
import {
	madeMeanwhile,
	newRepositories,
	newRepositoryUrl,
	type RepositoryChoice,
	repositoryName,
} from "@/lib/setup";
import { color, space } from "@/lib/theme";
import { projectAdded, useApp } from "@/stores/app";
import { recheckChats } from "@/stores/chat";
import { newThread } from "@/stores/here";

type Github = {
	readonly repositories: readonly RepositoryChoice[];
	readonly installationUrl: string;
	readonly canCreateRepository?: boolean;
	/** False: the account is linked, but the app is installed nowhere yet. */
	readonly installed?: boolean;
	/** Where the person lets ytimesy create repositories, when that is all it takes. */
	readonly approveCreationUrl?: string;
};

/** The server's answer when GitHub is not connected, or no longer. */
const CONNECT_FIRST = 409;
/** More than this and searching is quicker than scrolling. */
const MOST_ROWS = 60;
/** Fewer than this and looking is quicker than typing. */
const SEARCH_FROM = 8;
/** A repository made on GitHub takes a moment to reach the app's list. */
const LOOKS = 3;
const LOOK_EVERY_MS = 1_500;

/** Shows a page of GitHub's; resolves once the person is back in the app. */
async function backFrom(url: string) {
	const { type } = await WebBrowser.openBrowserAsync(url);
	// Android answers at once, with the page still in front.
	if (type !== "opened") return;
	await new Promise<void>((resolve) => {
		let away = AppState.currentState !== "active";
		const change = AppState.addEventListener("change", (state) => {
			if (state !== "active") away = true;
			else if (away) {
				change.remove();
				resolve();
			}
		});
	});
}

/** Name a new project, or open a repository. A thread in it follows. */
export default function AddProjectSheet() {
	const projects = useApp((state) => state.projects);
	const [github, setGithub] = useState<Github | null>(null);
	const [unconnected, setUnconnected] = useState(false);
	const [query, setQuery] = useState("");
	const [name, setName] = useState("");
	/** What is under way: "connect", "create", or a repository's id. */
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	/** Made on GitHub's own page, but not among the ones ytimesy may use. */
	const [hidden, setHidden] = useState<{
		readonly name: string;
		readonly before: readonly RepositoryChoice[];
	} | null>(null);

	const read = useCallback(async () => {
		try {
			const now = await getJson<Github>("/api/github/repositories");
			setGithub(now);
			setUnconnected(false);
			setError(null);
			return now;
		} catch (cause) {
			if (cause instanceof ApiError && cause.status === CONNECT_FIRST)
				setUnconnected(true);
			else setError(errorMessage(cause));
			return null;
		}
	}, []);
	useEffect(() => void read(), [read]);

	// Repositories chosen on GitHub show when the person comes back.
	const onGithub = useRef(false);
	useEffect(() => {
		const change = AppState.addEventListener("change", (next) => {
			if (next !== "active" || !onGithub.current) return;
			onGithub.current = false;
			void read();
		});
		return () => change.remove();
	}, [read]);
	const openGithub = async (url: string) => {
		onGithub.current = true;
		await WebBrowser.openBrowserAsync(url);
		void read();
	};

	const run = async (what: string, work: () => Promise<unknown>) => {
		if (busy) return;
		setBusy(what);
		setError(null);
		try {
			await work();
		} catch (cause) {
			haptic("failure");
			setError(errorMessage(cause));
		} finally {
			setBusy(null);
		}
	};
	const connect = () =>
		run("connect", async () => {
			if (github) await installGithubApp(github.installationUrl);
			else if (!(await connectGithub())) return;
			recheckChats();
			const now = await read();
			if (now && now.installed !== false) haptic("success");
			else if (now)
				setError(
					"One step is left on GitHub: choose repositories, then Install.",
				);
		});
	/** The project is there: its first thread opens. */
	const added = async (project: Project) => {
		await projectAdded(project);
		haptic("success");
		router.back();
		newThread(project.id);
	};
	const fromRepository = (repository: RepositoryChoice) =>
		postJson<Project>("/api/projects", {
			installationId: repository.installationId,
			repositoryId: repository.repositoryId,
			branch: addedProjectBranch(repository),
		});
	/** The new repository, opened as soon as ytimesy can see it. */
	const open = async (made: NonNullable<typeof hidden>) => {
		for (let n = 1; ; n += 1) {
			const now = await read();
			const found = madeMeanwhile(
				made.before,
				now?.repositories ?? [],
				made.name,
			);
			if (found) return added(await fromRepository(found));
			if (n === LOOKS) return setHidden(made);
			await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
		}
	};
	const allow = () =>
		run("allow", async () => {
			if (!hidden || !github) return;
			await backFrom(github.installationUrl);
			await open(hidden);
		});
	const wanted = repositoryName(name);
	const create = () =>
		run("create", async () => {
			if (!wanted || !github) return;
			setHidden(null);
			let allowed = github.canCreateRepository !== false;
			const { approveCreationUrl } = github;
			if (!allowed && approveCreationUrl) {
				// Asked once: from then on a name is all it takes.
				await backFrom(approveCreationUrl);
				allowed = (await read())?.canCreateRepository !== false;
				if (!allowed)
					throw new Error(
						"Approve the new permission on GitHub, then tap Create again.",
					);
			}
			if (allowed)
				return added(
					await postJson<Project>("/api/github/repositories", { name: wanted }),
				);
			await backFrom(newRepositoryUrl(wanted));
			await open({ name: wanted, before: github.repositories });
		});

	if (unconnected || github?.installed === false)
		return (
			<Sheet title="Connect GitHub">
				<Txt size="label" tone="secondary">
					{CONNECT_GITHUB_HINT}
				</Txt>
				{error ? <ErrorNote message={error} /> : null}
				<Button
					icon={<Mark of="github" size={19} tint={color.onPrimary} />}
					busy={busy === "connect"}
					onPress={connect}
					testID="connect-github"
					title="Connect GitHub"
				/>
			</Sheet>
		);

	const found = newRepositories(github?.repositories ?? [], projects, query);
	const total = found.length;
	const listed = github?.repositories.length ?? 0;
	return (
		<Sheet testID="add-project" title="New project" typing>
			{github ? (
				<>
					<View style={styles.create}>
						<Field
							accessibilityLabel="Project name"
							editable={busy === null}
							onChangeText={setName}
							onSubmitEditing={create}
							placeholder="Project name"
							returnKeyType="go"
							testID="project-name"
							value={name}
						/>
						<Button
							busy={busy === "create"}
							disabled={!wanted || busy !== null}
							onPress={create}
							testID="create-repository"
							title="Create"
						/>
						<Txt size="small" style={styles.center} tone="muted">
							{wanted
								? `Makes ${wanted}, private, on your GitHub.`
								: "A private repository on your GitHub."}
						</Txt>
					</View>
					{error ? <ErrorNote message={error} /> : null}
					{hidden ? (
						<View style={styles.create} testID="repository-hidden">
							<Txt size="label" tone="secondary">
								{`ytimesy can’t see ${hidden.name} yet. Choose it under Repository access on GitHub.`}
							</Txt>
							<Button
								busy={busy === "allow"}
								disabled={busy !== null}
								kind="quiet"
								onPress={allow}
								testID="allow-repository"
								title="Choose on GitHub"
							/>
						</View>
					) : null}
					<View style={styles.from}>
						<Mark of="github" size={16} tint={color.secondary} />
						<Txt size="label" style={styles.grow} tone="secondary" weight="600">
							Or open a repository
						</Txt>
					</View>
					{listed >= SEARCH_FROM || query ? (
						<Field
							accessibilityLabel="Search repositories"
							onChangeText={setQuery}
							placeholder="Search repositories"
							returnKeyType="search"
							value={query}
						/>
					) : null}
					<View>
						{found.slice(0, MOST_ROWS).map((repository) => {
							const id = String(repository.repositoryId);
							const [owner, ...rest] = repository.fullName.split("/");
							return (
								<Press
									accessibilityLabel={`Add ${repository.fullName}`}
									disabled={busy !== null}
									key={id}
									onPress={() =>
										run(id, async () => added(await fromRepository(repository)))
									}
									quietlyDisabled={busy === id}
									style={styles.row}
								>
									<View style={styles.names}>
										<Txt numberOfLines={1} size="row">
											{rest.join("/")}
										</Txt>
										<Txt numberOfLines={1} size="small" tone="muted">
											{owner}
										</Txt>
									</View>
									{busy === id ? (
										<ActivityIndicator color={color.muted} size="small" />
									) : repository.private ? (
										<Icon of={Lock} size={14} tint={color.muted} />
									) : null}
								</Press>
							);
						})}
						{total ? null : (
							<Txt size="label" tone="muted">
								{query.trim()
									? "No repositories match."
									: listed
										? "Every repository is already a project."
										: "ytimesy cannot see any repositories yet."}
							</Txt>
						)}
						{total > MOST_ROWS ? (
							<Txt size="small" style={styles.more} tone="muted">
								Search to see {total - MOST_ROWS} more.
							</Txt>
						) : null}
					</View>
					<Press
						accessibilityRole="link"
						onPress={() => openGithub(github.installationUrl)}
						style={styles.row}
						testID="github-access"
					>
						<Txt size="label" style={styles.grow} tone="secondary">
							Choose repositories on GitHub
						</Txt>
						<Icon of={ChevronRight} size={16} tint={color.muted} />
					</Press>
				</>
			) : error ? (
				<>
					<ErrorNote message={error} />
					<Button kind="quiet" onPress={() => void read()} title="Try again" />
				</>
			) : (
				<ActivityIndicator color={color.muted} />
			)}
		</Sheet>
	);
}

const styles = StyleSheet.create({
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 56,
	},
	grow: { flex: 1 },
	names: { flex: 1, gap: 2 },
	create: { gap: space.md },
	from: {
		alignItems: "center",
		borderTopColor: color.line,
		borderTopWidth: 1,
		flexDirection: "row",
		gap: space.sm,
		paddingTop: space.lg,
	},
	center: { textAlign: "center" },
	more: { paddingVertical: space.md },
});
