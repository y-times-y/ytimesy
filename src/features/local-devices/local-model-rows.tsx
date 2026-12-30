import { useMutation } from "@tanstack/react-query";
import { Server } from "lucide-react";
import { useState } from "react";
import { desktopBridge, type LocalChatsState } from "#/domain/desktop-bridge";
import {
	isLocalServer,
	type LocalServer,
	localServerAddress,
} from "#/domain/local-model-server";
import { localModelOptions } from "#/domain/local-route";
import { localSourceName } from "#/domain/local-sources";
import { shownError } from "#/lib/shown-error";

const count = (models: number) => `${models} model${models === 1 ? "" : "s"}`;

/** What the row says: the servers here and what they offer. */
export function localModelsLine(
	servers: NonNullable<LocalChatsState["modelServers"]>,
): string {
	if (!servers.length) return "Ollama, LM Studio or your own server";
	return servers
		.map(({ server, running, models }) =>
			running
				? `${localSourceName(server)}: ${count(models)}`
				: `${localSourceName(server)}: not running`,
		)
		.join(" · ");
}

/** Models on the person's own hardware: what was found, a test for each, and an address for any other server. */
export function LocalModelRows({ state }: { state: LocalChatsState }) {
	const [open, setOpen] = useState(false);
	const servers = state.modelServers ?? [];
	const models = localModelOptions(
		state.providers.filter(isLocalServer),
		state.planModels,
	);
	return (
		<>
			<li className="settings-row" data-kind="local-models">
				<div className="settings-row-main">
					<span className="settings-row-icon">
						<Server size={16} aria-hidden="true" />
					</span>
					<div className="settings-row-text">
						<span className="settings-row-title">Local models</span>
						<span className="settings-row-meta">
							{localModelsLine(servers)}
						</span>
					</div>
				</div>
				<div className="settings-row-actions">
					{models.length ? (
						<span className="settings-badge" data-tone="ok">
							Connected
						</span>
					) : null}
					<button
						type="button"
						className="settings-secondary"
						aria-expanded={open}
						onClick={() => setOpen((now) => !now)}
					>
						{open ? "Close" : models.length ? "Show" : "Add server"}
					</button>
				</div>
			</li>
			{open ? (
				<>
					{models.map((model) => (
						<LocalModelRow
							key={model.id}
							id={model.id}
							label={model.label}
							server={model.provider as LocalServer}
						/>
					))}
					<ServerRow
						saved={servers.find((row) => row.server === "local-server")?.url}
					/>
				</>
			) : null}
		</>
	);
}

function LocalModelRow({
	id,
	label,
	server,
}: {
	id: string;
	label: string;
	server: LocalServer;
}) {
	const test = useMutation({
		mutationFn: async () => {
			const problem = await desktopBridge()?.local?.testLocalModel?.(id);
			if (problem) throw new Error(problem);
		},
	});
	return (
		<li className="settings-row" data-local-model={id}>
			<div className="settings-row-main">
				<div className="settings-row-text">
					<span className="settings-row-title">{label}</span>
					<span className="settings-row-meta">{localSourceName(server)}</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{test.isSuccess ? (
					<span className="settings-badge" data-tone="ok">
						Works
					</span>
				) : null}
				<button
					type="button"
					className="settings-secondary"
					disabled={test.isPending}
					title="Asks the model to use a tool, which coding needs"
					onClick={() => test.mutate()}
				>
					{test.isPending ? "Testing…" : "Test"}
				</button>
			</div>
			{test.error ? (
				<p role="alert" className="local-error">
					{shownError(test.error)}
				</p>
			) : null}
		</li>
	);
}

/** The address of any other OpenAI-compatible server on this computer or network. */
function ServerRow({ saved }: { saved: string | undefined }) {
	const [url, setUrl] = useState("");
	const [key, setKey] = useState("");
	const saving = useMutation({
		mutationFn: async (input: { url: string; key?: string } | null) => {
			await desktopBridge()?.local?.saveModelServer?.(input);
		},
		onSuccess: () => {
			setUrl("");
			setKey("");
		},
	});
	const address = url.trim() ? localServerAddress(url) : null;
	return (
		<li className="settings-row" data-kind="local-server">
			<div className="settings-row-main">
				<div className="settings-row-text">
					<span className="settings-row-title">Another server</span>
					<span className="settings-row-meta">
						{saved ?? "llama.cpp, vLLM and others"}
					</span>
				</div>
			</div>
			<div className="settings-row-actions">
				{saved ? (
					<button
						type="button"
						className="settings-danger"
						disabled={saving.isPending}
						onClick={() => saving.mutate(null)}
					>
						Remove
					</button>
				) : (
					<form
						className="settings-row-actions"
						onSubmit={(event) => {
							event.preventDefault();
							if (address && "url" in address)
								saving.mutate({
									url: address.url,
									...(key.trim() ? { key: key.trim() } : {}),
								});
						}}
					>
						<input
							className="settings-input"
							aria-label="Server address"
							placeholder="localhost:8080"
							spellCheck={false}
							autoComplete="off"
							value={url}
							onChange={(event) => setUrl(event.target.value)}
						/>
						<input
							type="password"
							className="settings-input"
							aria-label="Server API key, if it needs one"
							placeholder="Key (optional)"
							autoComplete="off"
							value={key}
							onChange={(event) => setKey(event.target.value)}
						/>
						<button
							type="submit"
							className="settings-primary"
							disabled={!address || "problem" in address || saving.isPending}
						>
							{saving.isPending ? "Checking…" : "Add"}
						</button>
					</form>
				)}
			</div>
			{address && "problem" in address && url.trim().length > 8 ? (
				<p role="alert" className="local-error">
					{address.problem}
				</p>
			) : saving.error ? (
				<p role="alert" className="local-error">
					{shownError(saving.error)}
				</p>
			) : null}
		</li>
	);
}
