import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo } from "react";
import { createRoot } from "react-dom/client";
import { localRouteId } from "../../../src/domain/local-route";
import { localSections } from "../../../src/domain/local-sections";
import CliToolsSection from "../../../src/features/local-devices/cli-tools-section";
import {
	claudeCodeVersionOf,
	useCliTools,
} from "../../../src/features/local-devices/cli-tools-store";
import { LocalModels } from "../../../src/features/sessions/harness-picker";

// The Claude Code models of the computer's picker, gated by the installed CLI
// (the same call the real picker makes), next to Settings' Command line tools.
const MODELS = [
	["claude-sonnet-5-5", "Claude Sonnet 5.5"],
	["claude-fable-5-2", "Claude Fable 5.2"],
	["claude-mythos-5-2", "Claude Mythos 5.2"],
].map(([id, label]) => ({
	id: localRouteId("claude-code", id as string),
	label: label as string,
	provider: "claude-code" as const,
}));

function Picker() {
	const version = claudeCodeVersionOf(useCliTools());
	const sections = useMemo(
		() =>
			localSections(MODELS, { claudeCodeVersion: version }).filter(
				(section) => section.id === "claude-code",
			),
		[version],
	);
	return <LocalModels sections={sections} selectedRoute="" onSelect={() => {}} />;
}

createRoot(document.getElementById("root") as HTMLElement).render(
	<QueryClientProvider client={new QueryClient()}>
		<CliToolsSection computer={{ providers: ["codex"] }} />
	</QueryClientProvider>,
);
createRoot(document.getElementById("picker") as HTMLElement).render(
	<QueryClientProvider client={new QueryClient()}>
		<Picker />
	</QueryClientProvider>,
);
