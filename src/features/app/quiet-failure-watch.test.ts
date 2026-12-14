import { describe, expect, it, vi } from "vitest";
import {
	CONTROL_RECENT_MS,
	createQuietFailureWatch,
	EFFECT_WITHIN_MS,
	MISMATCH_AFTER_MS,
	SEND_DELIVERY_MS,
} from "./quiet-failure-watch";

function watch() {
	const report = vi.fn();
	return { report, w: createQuietFailureWatch(report) };
}

describe("a control and its effect", () => {
	it("a broken control (its effect never seen) is reported once, after its time", () => {
		const { report, w } = watch();
		w.used("model-pick", () => false, 0);
		w.tick(EFFECT_WITHIN_MS["model-pick"] - 1);
		expect(report).not.toHaveBeenCalled();
		w.tick(EFFECT_WITHIN_MS["model-pick"]);
		expect(report).toHaveBeenCalledExactlyOnceWith({
			kind: "no-effect",
			control: "model-pick",
		});
		w.tick(60_000);
		expect(report).toHaveBeenCalledOnce();
	});

	it("a working control (its effect seen in time) is not reported", () => {
		const { report, w } = watch();
		let done = false;
		w.used("archive", () => done, 0);
		w.tick(1000);
		done = true;
		w.tick(2000);
		w.tick(60_000);
		expect(report).not.toHaveBeenCalled();
	});

	it("every watched control has its own time", () => {
		for (const control of [
			"model-pick",
			"place-toggle",
			"archive",
			"rename",
			"send",
			"stop",
			"new-chat",
			"attach",
		] as const)
			expect(EFFECT_WITHIN_MS[control]).toBeGreaterThan(0);
	});

	it("a look that throws counts as not seen and never breaks the watch", () => {
		const { report, w } = watch();
		w.used(
			"rename",
			() => {
				throw new Error("gone");
			},
			0,
		);
		expect(() => w.tick(EFFECT_WITHIN_MS.rename)).not.toThrow();
		expect(report).toHaveBeenCalledWith({
			kind: "no-effect",
			control: "rename",
		});
	});
});

describe("a send and its delivery", () => {
	it("a send seen in the chat but still sending after the delivery time is undelivered", () => {
		const { report, w } = watch();
		w.used("send", () => true, 0, { delivered: () => false });
		w.tick(100);
		w.tick(100 + SEND_DELIVERY_MS - 1);
		expect(report).not.toHaveBeenCalled();
		w.tick(100 + SEND_DELIVERY_MS);
		expect(report).toHaveBeenCalledExactlyOnceWith({
			kind: "send-undelivered",
			control: "send",
		});
	});

	it("a delivered send is not reported", () => {
		const { report, w } = watch();
		w.used("send", () => true, 0, { delivered: () => true });
		w.tick(100);
		w.tick(100 + SEND_DELIVERY_MS);
		expect(report).not.toHaveBeenCalled();
	});

	it("a send that never showed is a control with no effect, not an undelivered one", () => {
		const { report, w } = watch();
		w.used("send", () => false, 0, { delivered: () => false });
		w.tick(EFFECT_WITHIN_MS.send + SEND_DELIVERY_MS);
		expect(report).toHaveBeenCalledExactlyOnceWith({
			kind: "no-effect",
			control: "send",
		});
	});
});

describe("what the chat shows against what is held", () => {
	it("a mismatch that lasts is reported once per chat and field", () => {
		const { report, w } = watch();
		w.look("place", "chat-a", true, 0);
		w.look("place", "chat-a", true, MISMATCH_AFTER_MS - 1);
		expect(report).not.toHaveBeenCalled();
		w.look("place", "chat-a", true, MISMATCH_AFTER_MS);
		expect(report).toHaveBeenCalledExactlyOnceWith({
			kind: "state-mismatch",
			field: "place",
		});
		w.look("place", "chat-a", true, 60_000);
		w.look("model", "chat-a", true, 60_000);
		w.look("model", "chat-a", true, 60_000 + MISMATCH_AFTER_MS);
		expect(report).toHaveBeenCalledTimes(2);
		expect(JSON.stringify(report.mock.calls)).not.toContain("chat-a");
	});

	it("a mismatch that settles (a move, a read landing) is not reported", () => {
		const { report, w } = watch();
		w.look("model", "chat-a", true, 0);
		w.look("model", "chat-a", false, 1000);
		w.look("model", "chat-a", true, 2000);
		w.look("model", "chat-a", true, 2000 + MISMATCH_AFTER_MS - 1);
		expect(report).not.toHaveBeenCalled();
	});
});

describe("error toasts and page errors", () => {
	it("an error toast names the control used just before it, never its words", () => {
		const { report, w } = watch();
		w.used("archive", () => true, 0);
		w.tick(10);
		w.toast({ type: "error", text: "Could not archive My secret chat" }, 500);
		expect(report).toHaveBeenCalledExactlyOnceWith({
			kind: "error-toast",
			control: "archive",
		});
		w.toast(
			{ type: "", text: "Couldn't copy to the clipboard." },
			500 + CONTROL_RECENT_MS + 1,
		);
		expect(report).toHaveBeenLastCalledWith({
			kind: "error-toast",
			control: "none",
		});
	});

	it("a plain toast is not reported", () => {
		const { report, w } = watch();
		w.toast({ type: "success", text: "Copied the last reply." }, 0);
		w.toast({ type: "", text: "Moved to this computer." }, 0);
		expect(report).not.toHaveBeenCalled();
	});

	it("a page error is reported with the thrown value (its class only is kept later)", () => {
		const { report, w } = watch();
		const error = new TypeError("x");
		w.pageError(error, 0);
		expect(report).toHaveBeenCalledExactlyOnceWith({
			kind: "page-error",
			control: "none",
			error,
		});
	});
});
