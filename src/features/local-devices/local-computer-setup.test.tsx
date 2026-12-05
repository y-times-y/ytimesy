import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { LocalChatsState } from "#/domain/desktop-bridge";

const { LocalComputerSetup } = await import("./local-computer-setup");

const base: LocalChatsState = {
	paired: true,
	deviceId: "d1",
	lastDeviceId: "d1",
	autoPair: true,
	expiresAt: 1,
	runner: "running",
	running: 0,
	providers: ["openai"],
	folders: ["/Users/a/app"],
};
const device = { id: "d1", name: "My Mac", remoteStarts: false };

function render(
	state: LocalChatsState,
	listed: typeof device | null = device,
	contentHome?: "device" | "account",
) {
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<LocalComputerSetup
				state={state}
				device={listed ?? undefined}
				{...(contentHome ? { contentHome } : {})}
			/>
		</QueryClientProvider>,
	);
}

it("shows the computer's name and status with the remote-starts switch, off by default", () => {
	const html = render(base);
	expect(html).toContain("My Mac");
	expect(html).toContain("Ready");
	expect(html).toContain("Let my other devices start chats here");
	expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/);
	// No name to type and no step to turn on.
	expect(html).not.toContain("Computer name");
	expect(html).not.toContain(">Turn on<");
});

it("shows the switch on when the computer accepts remote starts", () => {
	expect(render(base, { ...device, remoteStarts: true })).toMatch(
		/role="switch"[^>]*aria-checked="true"/,
	);
});

it("keeps Turn off last, in a row that says what it switches", () => {
	const html = render(base);
	expect(html).not.toContain("Advanced");
	const advanced = html.indexOf("Chats on this computer");
	expect(advanced).toBeGreaterThan(-1);
	expect(html.indexOf(">Turn off<")).toBeGreaterThan(advanced);
});

it("connects by itself: an unpaired app that pairs automatically has nothing to click", () => {
	const html = render({
		...base,
		paired: false,
		deviceId: null,
		runner: "off",
	});
	expect(html).toContain("Connecting");
	expect(html).not.toContain(">Turn on<");
});

it("uses the shared settings sections and list rows, not cards", () => {
	const html = render(base);
	expect(html).toContain("settings-section-head");
	expect(html).toContain("settings-group");
	expect(html).toContain("<h3>Computer</h3>");
	expect(html).toContain("<h3>Models on this computer</h3>");
	expect(html).toContain("<h3>Projects</h3>");
	expect(html).not.toContain("local-card");
});

it("names the models by what they are for, with one-line meta", () => {
	const html = render(base);
	for (const title of ["Claude Code", "Codex", "Grok", "API keys"])
		expect(html).toContain(`aria-label="${title}"`);
	expect(html).not.toContain("ChatGPT subscription");
	expect(html).toContain("Runs here with your plan");
});

it("lists folders as rows with a remove action and an add action", () => {
	const html = render(base);
	expect(html).toContain('aria-label="Remove app"');
	expect(html).toContain("Add project folder");
});

it("waits for the device before showing the switch value", () => {
	expect(render(base, null)).toContain('aria-busy="true"');
});

it("greys the model and project sections until the computer is on", () => {
	const html = render({
		...base,
		paired: false,
		deviceId: null,
		runner: "off",
	});
	expect(html.match(/data-off=""/g)).toHaveLength(2);
	expect(html).toContain("Turn on this computer first.");
});

it("offers Turn on only after the person turned the computer off", () => {
	const html = render({
		...base,
		paired: false,
		deviceId: null,
		runner: "off",
		autoPair: false,
		message: "This computer was removed from your account.",
	});
	expect(html).toContain(">Turn on<");
	expect(html).toContain("removed from your account");
	expect(html).not.toContain("Let my other devices start chats here");
});

it("says where the history lives per mode, and nothing about it until the mode is known (no snap)", () => {
	expect(render(base, device, "account")).toContain(
		"Your history stays in your account.",
	);
	const local = render(base, device, "device");
	expect(local).toContain("New chats here are saved on this computer.");
	expect(local).not.toContain("stays in your account");
	// Unknown mode (the listing has not arrived): the warning alone, no history claim either way.
	const unknown = render(base);
	expect(unknown).toContain("Local chats can run commands");
	expect(unknown).not.toContain("history");
	expect(unknown).not.toContain("saved on this computer");
});
