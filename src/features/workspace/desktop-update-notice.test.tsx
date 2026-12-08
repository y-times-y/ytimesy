import fs from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { updatePrompt } from "#/domain/desktop-update";
import { UpdatePromptNote } from "./desktop-update-notice";

const ready = {
	kind: "ready" as const,
	version: "0.2.0",
	forced: false,
	snoozed: false,
	chatRunning: false,
	installWhenIdle: false,
};

it("shows the title and the two buttons, detail only in a tooltip", () => {
	const prompt = updatePrompt({ update: ready, asking: false });
	if (!prompt) throw new Error("expected a prompt");
	const html = renderToStaticMarkup(
		<UpdatePromptNote prompt={prompt} version="0.2.0" onAction={vi.fn()} />,
	);
	expect(html).toContain("Update ready: ytimesy 0.2.0");
	expect(html).toContain("Install now");
	expect(html).toContain("Remind me later");
	expect(html).toContain('title="');
	expect(html).not.toMatch(/out of date|check for updates|reload/i);
});

it("the minimum-version prompt has Install now only, with the reason in a tooltip", () => {
	const prompt = updatePrompt({
		update: { ...ready, forced: true },
		asking: false,
	});
	if (!prompt) throw new Error("expected a prompt");
	const html = renderToStaticMarkup(
		<UpdatePromptNote prompt={prompt} version="0.2.0" onAction={vi.fn()} />,
	);
	expect(html).toContain("Install now");
	expect(html).not.toContain("Remind me later");
	expect(html).toMatch(/title="[^"]*security/i);
});

it("the desktop never says the app is out of date, in any file of the page", () => {
	for (const file of [
		"src/features/workspace/desktop-update-notice.tsx",
		"src/features/workspace/reconnecting-notice.tsx",
		"src/domain/desktop-update.ts",
	])
		expect(fs.readFileSync(file, "utf8"), file).not.toMatch(
			/out of date|pageNewer/,
		);
});

it("an app below the server's minimum gets a full-page 'Update required' with Update now", () => {
	const prompt = updatePrompt({
		update: {
			kind: "required",
			version: "0.3.0",
			minimum: "0.3.0",
			ready: false,
			downloading: false,
			manual: false,
			chatRunning: false,
			installWhenIdle: false,
		},
		asking: false,
	});
	if (!prompt) throw new Error("expected a prompt");
	const html = renderToStaticMarkup(
		<UpdatePromptNote prompt={prompt} version="0.3.0" onAction={vi.fn()} />,
	);
	expect(html).toContain('data-desktop-update="required"');
	expect(html).toContain("Update required");
	expect(html).toContain("Update now");
	// No way past it from the page: no secondary button.
	expect(html).not.toContain("Remind me later");
});

it("a download in progress is shown but cannot be pressed twice", () => {
	const prompt = updatePrompt({
		update: {
			kind: "required",
			version: "0.3.0",
			minimum: "0.3.0",
			ready: false,
			downloading: true,
			manual: false,
			chatRunning: false,
			installWhenIdle: false,
		},
		asking: false,
	});
	if (!prompt) throw new Error("expected a prompt");
	const html = renderToStaticMarkup(
		<UpdatePromptNote prompt={prompt} version="0.3.0" onAction={vi.fn()} />,
	);
	expect(html).toContain("Downloading…");
	expect(html).toContain("disabled");
});

it("the top-right note never shows a Reload: the bottom-right card is the web's one", () => {
	const source = fs.readFileSync(
		"src/features/workspace/reconnecting-notice.tsx",
		"utf8",
	);
	expect(source).toMatch(/notice\.kind === "update"\) return desktopNote/);
	expect(source).not.toMatch(/window\.location\.reload/);
});
