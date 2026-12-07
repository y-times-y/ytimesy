import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { ChatPlaceView } from "#/domain/chat-place-toggle";
import { ChatPlaceToggle } from "./chat-place-toggle";

type Shown = Extract<ChatPlaceView, { show: true }>;
const target = {
	deviceId: "a",
	deviceName: "Studio",
	folder: "/p/demo-app",
	folderName: "demo-app",
	here: true,
};
const cloudChat: Shown = {
	show: true,
	active: "cloud",
	device: { targets: [target] },
	cloud: {},
};
const render = (
	view: Shown,
	over: Partial<Parameters<typeof ChatPlaceToggle>[0]> = {},
) =>
	renderToStaticMarkup(
		<ChatPlaceToggle
			view={view}
			pending={null}
			onSelect={() => {}}
			{...over}
		/>,
	);

it("is a radiogroup of two options with the active one checked", () => {
	const html = render(cloudChat);
	expect(html).toContain('role="radiogroup"');
	expect(html).toContain("This computer");
	expect(html).toContain("Cloud");
	expect(html.match(/role="radio"/g)).toHaveLength(2);
	expect(html).toMatch(
		/aria-checked="true"[^>]*data-active="true"[^>]*>(?:<svg[^>]*><\/svg>|<svg.*?<\/svg>)Cloud/s,
	);
	expect(html).not.toContain("<p>");
});

it("marks This computer active for a chat on a computer, with the folder after it", () => {
	const html = render(
		{ show: true, active: "device", device: { targets: [] }, cloud: {} },
		{ folderLabel: "demo-app" },
	);
	expect(html).toMatch(
		/aria-checked="true"[^>]*data-active="true"[^>]*>(?:<svg.*?<\/svg>)This computer/s,
	);
	expect(html).toContain("demo-app");
});

it("names the computer a chat is on when it is not this one", () => {
	const html = render(
		{ show: true, active: "device", device: { targets: [] }, cloud: {} },
		{ computerName: "Old PC" },
	);
	expect(html).toContain("Old PC");
});

it("keeps a disabled option focusable with its reason as the tooltip", () => {
	const html = render({
		...cloudChat,
		device: {
			targets: [],
			disabled: "Add this project's folder on this computer.",
		},
	});
	expect(html).toContain('aria-disabled="true"');
	expect(html).toContain(
		'title="Add this project&#x27;s folder on this computer."',
	);
});

it("shows a pending state while switching", () => {
	const html = render(cloudChat, { pending: "device" });
	expect(html).toContain("Moving…");
	expect(html).toContain('aria-busy="true"');
});

it("shows a refusal as an alert", () => {
	const html = render(cloudChat, {
		error: "Stop the running turn before moving the chat.",
	});
	expect(html).toContain('role="alert"');
	expect(html).toContain("Stop the running turn");
});

it("choosing Cloud on a chat on this computer never pushes or flips by itself", async () => {
	// The branch is pushed and the row flipped only by move_to_cloud, after the
	// person approved the plan and the native dialog (a content-free chat's
	// flip is refused by the server's own triggers anyway).
	const { readFileSync } = await import("node:fs");
	const source = readFileSync(
		new URL("./local-chat-place.tsx", import.meta.url),
		"utf8",
	);
	const toCloud = source.slice(
		source.indexOf('if (option === "cloud")'),
		source.indexOf("// To a computer."),
	);
	expect(toCloud).toContain("onAskAgentToMove");
	expect(toCloud).not.toMatch(/pushChatBranch|toCloud\(|moveChatToCloud/);
});
