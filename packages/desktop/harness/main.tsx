import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ContinueSessionCard } from "../../../src/features/local-import/continue-session-card";

createRoot(document.getElementById("root") as HTMLElement).render(
	<QueryClientProvider client={new QueryClient()}>
		<ContinueSessionCard githubConnected />
	</QueryClientProvider>,
);
