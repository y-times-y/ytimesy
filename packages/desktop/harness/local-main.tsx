import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { LocalDevicesSettings } from "../../../src/features/local-devices/local-devices-settings";

createRoot(document.getElementById("root") as HTMLElement).render(
	<QueryClientProvider client={new QueryClient()}>
		<LocalDevicesSettings />
	</QueryClientProvider>,
);

// What workspace-home does after a local send: the server queues the turn
// for this computer, and the page wakes the app's runner.
const turn = document.getElementById("turn") as HTMLElement;
document.getElementById("send")?.addEventListener("click", async () => {
	const local = window.ytimesyDesktop?.local;
	const state = await local?.status();
	const response = await fetch("/harness/send", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ folder: state?.folders[0] ?? null }),
	});
	if (!response.ok) {
		turn.textContent = await response.text();
		turn.dataset.state = "refused";
		return;
	}
	local?.wake();
	const poll = async () => {
		const row = (await (await fetch("/harness/turn")).json()) as {
			state: string;
			text: string;
		};
		turn.dataset.state = row.state;
		turn.textContent = `${row.state}\n\n${row.text}`;
		if (row.state === "queued" || row.state === "running")
			setTimeout(poll, 300);
	};
	void poll();
});
