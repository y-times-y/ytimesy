import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { LocalChatsState } from "#/domain/desktop-bridge";

// The setup card's options pull in the whole cloud model flow; only the card's
// frame matters here.
vi.mock("../onboarding/setup-options", () => ({
	ACTION: "action",
	Option: (props: {
		title: string;
		line: string;
		children: ReactNode;
	}) => (
		<div>
			<p>{props.title}</p>
			<p>{props.line}</p>
			{props.children}
		</div>
	),
}));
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
	listed: typeof device | undefined = device,
) {
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<LocalComputerSetup state={state} device={listed} />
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

it("keeps Turn off as an advanced option", () => {
	const html = render(base);
	const advanced = html.indexOf("Advanced");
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
