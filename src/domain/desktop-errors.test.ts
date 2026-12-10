import { expect, it } from "vitest";
import {
	desktopErrorMessage,
	desktopErrorView,
	FOLDER_NOT_SET_UP,
} from "./desktop-errors";

const remote = (channel: string, text: string) =>
	new Error(`Error invoking remote method '${channel}': Error: ${text}`);

it("turns the folder refusal of every bridge call into a short line with the choose-folder action", () => {
	for (const [channel, text] of [
		["ytimesy:local-push-branch", "This computer did not pick that folder."],
		["ytimesy:local-adopt-branch", "This computer did not pick that folder."],
		["ytimesy:local-push-approved", "This computer did not pick that folder."],
		[
			"ytimesy:local-set-default-push-guard",
			"This computer did not pick that folder.",
		],
		["ytimesy:local-reveal-chat", "This computer did not pick that folder."],
		[
			"ytimesy:local-list-chat-files",
			"This computer did not pick that folder.",
		],
		[
			"ytimesy:local-set-default-push-guard",
			"That folder was not picked on this computer.",
		],
	] as const) {
		const view = desktopErrorView(remote(channel, text));
		expect(view).toEqual({
			message: FOLDER_NOT_SET_UP,
			action: "choose-folder",
		});
		expect(view.message).not.toMatch(/Error invoking|remote method|ytimesy:/);
	}
});

it("the exact string the owner saw becomes the plain line", () => {
	const raw =
		"Error invoking remote method 'ytimesy:local-push-branch': Error: This computer did not pick that folder.";
	expect(desktopErrorView(new Error(raw)).message).toBe(
		"This chat's folder isn't set up on this computer.",
	);
	expect(desktopErrorView(raw).action).toBe("choose-folder");
});

it("says a gone folder is gone, and still offers to choose it again", () => {
	const view = desktopErrorView(
		remote(
			"ytimesy:local-adopt-branch",
			"The chat's folder is gone from this computer (/Users/a/code/app).",
		),
	);
	expect(view.action).toBe("choose-folder");
	expect(view.message).toBe("This chat's folder is gone from this computer.");
});

it("strips the wrapper and keeps the app's own plain words", () => {
	expect(
		desktopErrorMessage(
			remote("ytimesy:local-write-chat-file", "This file isn't text."),
		),
	).toBe("This file isn't text.");
	expect(
		desktopErrorMessage(
			new Error(
				"Error invoking remote method 'ytimesy:local-terminal-open': Error: Could not start a shell.",
			),
		),
	).toBe("Could not start a shell.");
	expect(
		desktopErrorView(new Error("Could not start a shell.")).action,
	).toBeNull();
});

it("maps the app's terse validation and cancel messages", () => {
	expect(
		desktopErrorMessage(remote("ytimesy:local-push-branch", "Invalid chat.")),
	).toBe("That did not work. Reload the page and try again.");
	expect(
		desktopErrorMessage(
			remote("ytimesy:local-push-approved", "The push was cancelled."),
		),
	).toBe("Push cancelled.");
	expect(
		desktopErrorMessage(
			new Error(
				"Error invoking remote method 'ytimesy:local-choose-chat-folder': Error: No handler registered for 'ytimesy:local-choose-chat-folder'",
			),
		),
	).toBe("This version of the app can't do that yet. Update the app.");
	expect(
		desktopErrorMessage(
			new Error("No handler registered for 'ytimesy:local-reveal-chat'"),
		),
	).toBe("This version of the app can't do that yet. Update the app.");
});

it("never shows the wrapper, even when it is nested or the error is not an Error", () => {
	expect(
		desktopErrorMessage(
			new Error(
				"Error invoking remote method 'a': Error: Error invoking remote method 'b': Error: Nothing to push.",
			),
		),
	).toBe("Nothing to push.");
	expect(
		desktopErrorMessage("Error invoking remote method 'a': Error: Oops."),
	).toBe("Oops.");
	expect(desktopErrorMessage(undefined, "Could not move the chat.")).toBe(
		"Could not move the chat.",
	);
	expect(
		desktopErrorMessage(
			new Error("Error invoking remote method 'a': Error: "),
			"Fallback.",
		),
	).toBe("Fallback.");
});
