import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
	useServerFn: (fn: unknown) => fn,
	createServerFn: () => {
		const chain = { validator: () => chain, handler: () => vi.fn() };
		return chain;
	},
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: vi.fn() }));
vi.mock("#/server/adapters/training-consent", () => ({}));
vi.mock("#/server/auth/auth", () => ({}));
vi.mock("#/server/http", () => ({}));

import { resetLocalFirstActive } from "#/domain/local-first-active";
import {
	CLOUD_DIALOG_TITLE,
	CLOUD_SWITCH_LABEL,
	DesktopPrivacyCard,
	LOCAL_PRIVACY_TITLE,
	localPrivacyLines,
} from "./desktop-privacy-card";

const text = (html: string) => html.replace(/<[^>]+>/g, " ");
const switches = (html: string) =>
	[...html.matchAll(/role="switch"[^>]*aria-checked="(true|false)"/g)].map(
		(match) => match[1],
	);

afterEach(() => resetLocalFirstActive());

it("leads with the local section, then the cloud section, one Continue, every switch off", () => {
	const html = renderToStaticMarkup(
		<DesktopPrivacyCard
			variant="onboarding"
			telemetry
			cloud
			onContinue={vi.fn()}
		/>,
	);
	const plain = text(html);
	expect(plain.indexOf(LOCAL_PRIVACY_TITLE)).toBeGreaterThan(-1);
	expect(plain.indexOf("Share usage and crash reports")).toBeGreaterThan(
		plain.indexOf(LOCAL_PRIVACY_TITLE),
	);
	expect(plain.indexOf("If you use cloud agents")).toBeGreaterThan(
		plain.indexOf("Share usage and crash reports"),
	);
	expect(plain).toContain(CLOUD_SWITCH_LABEL);
	expect(switches(html)).toEqual(["false", "false"]);
	expect(html.match(/>Continue</g)).toHaveLength(1);
	expect(plain).not.toContain("Cancel");
});

it("never talks about cloud chats or training when only usage is asked", () => {
	const html = renderToStaticMarkup(
		<DesktopPrivacyCard
			variant="onboarding"
			telemetry
			cloud={false}
			onContinue={vi.fn()}
		/>,
	);
	expect(text(html)).not.toMatch(/cloud|train/i);
	expect(switches(html)).toEqual(["false"]);
});

it("is the cloud part only, with Cancel, as the fallback dialog", () => {
	const html = renderToStaticMarkup(
		<DesktopPrivacyCard
			variant="dialog"
			telemetry={false}
			cloud
			onContinue={vi.fn()}
			onCancel={vi.fn()}
		/>,
	);
	const plain = text(html);
	expect(plain).toContain(CLOUD_DIALOG_TITLE);
	expect(plain).toContain("saved in your account");
	expect(plain).toContain("Cancel");
	expect(plain).not.toContain(LOCAL_PRIVACY_TITLE);
	expect(plain).not.toContain("usage and crash");
	expect(switches(html)).toEqual(["false"]);
});

it("makes the strong local claim only in the local-only mode, and says what the server keeps otherwise", () => {
	const active = localPrivacyLines(true, true).join(" ");
	expect(active).toContain("only on this computer");
	expect(active).toContain("never on ytimesy's servers");
	// Local storage without that mode: the server keeps a short record of each chat.
	const storage = localPrivacyLines(true).join(" ");
	expect(storage).not.toContain("never on ytimesy's servers");
	expect(storage).not.toContain("only on this computer");
	expect(storage).toContain("keep only that a chat exists");
	expect(storage).toContain("never its messages or files");
	const off = localPrivacyLines(false).join(" ");
	// Today's default: no claim that nothing leaves the computer.
	expect(off).not.toMatch(/only on this computer|never|encrypted/i);
	expect(off).toContain("saved in your account");
	expect(off).toContain("straight from this computer to the provider");
	// Unknown (the app has not said yet) shows the non-active wording.
	const html = renderToStaticMarkup(
		<DesktopPrivacyCard
			variant="onboarding"
			telemetry
			cloud={false}
			onContinue={vi.fn()}
		/>,
	);
	expect(text(html)).toContain("saved in your account");
	expect(text(html)).not.toContain("never on ytimesy's servers");
});

it("never claims the server does not see messages sent from another device", () => {
	for (const active of [true, false])
		expect(localPrivacyLines(active).join(" ")).not.toMatch(/never sees/i);
});
