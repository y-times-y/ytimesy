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
const device = {
	id: "d1",
	name: "My Mac",
	remoteStarts: false,
	remoteReads: true,
};
const SEE = "Let my other devices use chats here";
const ASK = "Ask before a new device can use chats here";
/** What the switch with this name shows. */
const switchState = (html: string, name: string) => {
	const tag = (html.match(/<button[^>]*role="switch"[^>]*>/g) ?? []).find(
		(one) => one.includes(`aria-label="${name}"`),
	);
	return tag && /aria-checked="(\w+)"/.exec(tag)?.[1];
};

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
	expect(switchState(html, "Let my other devices start chats here")).toBe(
		"false",
	);
	// No name to type and no step to turn on.
	expect(html).not.toContain("Computer name");
	expect(html).not.toContain(">Turn on<");
});

it("shows the switch on when the computer accepts remote starts", () => {
	expect(
		switchState(
			render(base, { ...device, remoteStarts: true }),
			"Let my other devices start chats here",
		),
	).toBe("true");
});

it("lets other devices use the chats by default, without asking first", () => {
	const html = render({
		...base,
		chatAccess: { allowed: true, askFirst: false },
	});
	expect(switchState(html, SEE)).toBe("true");
	expect(switchState(html, ASK)).toBe("false");
	expect(html.indexOf(ASK)).toBeGreaterThan(html.indexOf(SEE));
});

it("shows off when either the account or this computer says off, and asks nothing then", () => {
	const here = render({
		...base,
		chatAccess: { allowed: false, askFirst: true },
	});
	expect(switchState(here, SEE)).toBe("false");
	expect(here).not.toContain(ASK);
	expect(
		switchState(render(base, { ...device, remoteReads: false }), SEE),
	).toBe("false");
});

it("has no ask-first row in an older app, which cannot keep that choice", () => {
	const html = render(base);
	expect(switchState(html, SEE)).toBe("true");
	expect(html).not.toContain(ASK);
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

it("signs in to Grok here, with the code while it waits and why it failed", () => {
	const ready = render({ ...base, grokSignIn: { status: "ready" } });
	expect(ready).toContain("Sign in with Grok");
	expect(ready).toContain("Add key");
	expect(render({ ...base, grokSignIn: { status: "signed-out" } })).toContain(
		"Signed out on this computer",
	);
	const waiting = render({
		...base,
		grokSignIn: {
			status: "pending",
			userCode: "ABCD-1234",
			verificationUrl: "https://accounts.x.ai/device",
		},
	});
	expect(waiting).toContain("ABCD-1234");
	expect(waiting).toContain('href="https://accounts.x.ai/device"');
	expect(waiting).not.toContain("Sign in with Grok");
	const failed = render({
		...base,
		grokSignIn: { status: "failed", message: "xAI sign-in was declined." },
	});
	expect(failed).toContain("xAI sign-in was declined.");
	expect(failed).toContain("Sign in with Grok");
});

it("offers no Grok sign-in in an older app, or once Grok is connected", () => {
	expect(render(base)).not.toContain("Sign in with Grok");
	expect(
		render({ ...base, providers: ["xai"], grokSignIn: { status: "ready" } }),
	).not.toContain("Sign in with Grok");
});
