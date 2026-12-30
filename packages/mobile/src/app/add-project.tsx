import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { ArrowUpRight, ChevronRight, Lock, Plus } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, StyleSheet, View } from "react-native";
import { addedProjectBranch } from "#/domain/add-project";
import { Field } from "@/components/field";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, Icon, Press, Txt } from "@/components/ui";
import { ApiError, errorMessage, getJson, postJson } from "@/lib/api";
import type { Project } from "@/lib/chats";
import { connectGithub } from "@/lib/github";
import { haptic } from "@/lib/haptics";
import {
	newRepositories,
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
};

const NEW_REPOSITORY_URL = "https://github.com/new?visibility=private";
/** The server's answer when GitHub is not connected, or no longer. */
const CONNECT_FIRST = 409;
/** More than this and searching is quicker than scrolling. */
const MOST_ROWS = 60;

/** Connect GitHub, then pick a repository or make a new one. A thread in it follows. */
export default function AddProjectSheet() {
	const projects = useApp((state) => state.projects);
	const [github, setGithub] = useState<Github | null>(null);
	const [unconnected, setUnconnected] = useState(false);
	const [query, setQuery] = useState("");
	/** The new repository's name; null while none is being made. */
	const [name, setName] = useState<string | null>(null);
	/** What is under way: "connect", "create", or a repository's id. */
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const read = useCallback(async () => {
		try {
			setGithub(await getJson<Github>("/api/github/repositories"));
			setUnconnected(false);
			setError(null);
		} catch (cause) {
			if (cause instanceof ApiError && cause.status === CONNECT_FIRST)
				return setUnconnected(true);
			setError(errorMessage(cause));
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
			if (!(await connectGithub())) return;
			haptic("success");
			recheckChats();
			await read();
		});
	const add = (what: string, path: string, body: unknown) =>
		run(what, async () => {
			const project = await postJson<Project>(path, body);
			await projectAdded(project);
			haptic("success");
			router.back();
			newThread(project.id);
		});

	if (unconnected)
		return (
			<Sheet title="Connect GitHub">
				<Txt size="label" tone="secondary">
					Your agents work in your repositories. You choose which ones.
				</Txt>
				{error ? <ErrorNote message={error} /> : null}
				<Button
					busy={busy === "connect"}
					onPress={connect}
					testID="connect-github"
					title="Connect GitHub"
				/>
			</Sheet>
		);

	const found = newRepositories(github?.repositories ?? [], projects, query);
	const wanted = name === null ? null : repositoryName(name);
	return (
		<Sheet testID="add-project" title="Add a project" typing>
			{error ? <ErrorNote message={error} /> : null}
			{github ? (
				<>
					{name === null ? (
						<Press
							onPress={() =>
								github.canCreateRepository === false
									? openGithub(NEW_REPOSITORY_URL)
									: setName("")
							}
							style={styles.row}
							testID="new-repository"
						>
							<Icon of={Plus} tint={color.text} />
							<Txt size="row" style={styles.grow}>
								New repository
							</Txt>
							{github.canCreateRepository === false ? (
								<Icon of={ArrowUpRight} size={16} tint={color.muted} />
							) : null}
						</Press>
					) : (
						<View style={styles.create}>
							<Field
								accessibilityLabel="Repository name"
								autoFocus
								editable={busy === null}
								onChangeText={setName}
								placeholder="my-new-app"
								returnKeyType="done"
								value={name}
							/>
							<View style={styles.buttons}>
								<Button
									disabled={busy !== null}
									kind="quiet"
									onPress={() => setName(null)}
									style={styles.grow}
									title="Cancel"
								/>
								<Button
									busy={busy === "create"}
									disabled={!wanted || busy !== null}
									onPress={() =>
										add("create", "/api/github/repositories", { name: wanted })
									}
									style={styles.grow}
									testID="create-repository"
									title="Create"
								/>
							</View>
							<Txt size="small" tone="muted">
								Private, on your GitHub.
							</Txt>
						</View>
					)}
					{name === null && github.repositories.length ? (
						<Field
							accessibilityLabel="Search repositories"
							onChangeText={setQuery}
							placeholder="Search repositories"
							returnKeyType="search"
							value={query}
						/>
					) : null}
					{name === null ? (
						<>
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
												add(id, "/api/projects", {
													installationId: repository.installationId,
													repositoryId: repository.repositoryId,
													branch: addedProjectBranch(repository),
												})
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
								{found.length ? null : (
									<Txt size="label" tone="muted">
										{query.trim()
											? "No repositories match."
											: github.repositories.length
												? "Every repository is already a project."
												: "ytimesy cannot see any repositories yet."}
									</Txt>
								)}
								{found.length > MOST_ROWS ? (
									<Txt size="small" style={styles.more} tone="muted">
										Search to see {found.length - MOST_ROWS} more.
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
					) : null}
				</>
			) : error ? (
				<Button kind="quiet" onPress={() => void read()} title="Try again" />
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
	buttons: { flexDirection: "row", gap: space.sm },
	more: { paddingVertical: space.md },
});
