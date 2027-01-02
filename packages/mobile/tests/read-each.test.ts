import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readEach } from "@/lib/read-each";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const after = <T,>(ms: number, value: T) => new Promise<T>((done) => setTimeout(() => done(value), ms));
const never = () => new Promise<string>(() => undefined);

it("shows all at once when all are quick, so nothing jumps", async () => {
	const show = vi.fn();
	const reading = readEach([{ id: "a" }, { id: "b" }], ({ id }) => after(id === "a" ? 100 : 900, id), show);
	await vi.advanceTimersByTimeAsync(1_000);
	await reading;
	expect(show.mock.calls).toEqual([[{ a: "a", b: "b" }]]);
});

it("does not let one project that never answers hide the others", async () => {
	const show = vi.fn();
	void readEach([{ id: "a" }, { id: "b" }, { id: "c" }], ({ id }) => (id === "b" ? never() : after(id === "a" ? 100 : 3_000, id)), show);
	await vi.advanceTimersByTimeAsync(1_600);
	expect(show).toHaveBeenLastCalledWith({ a: "a" });
	await vi.advanceTimersByTimeAsync(2_000);
	expect(show).toHaveBeenLastCalledWith({ a: "a", c: "c" });
});

it("fails only when nothing could be read", async () => {
	const show = vi.fn();
	const refused = () => Promise.reject(new Error("no"));
	await expect(readEach([{ id: "a" }], refused, show)).rejects.toThrow("no");
	expect(show).not.toHaveBeenCalled();
	await readEach([{ id: "a" }, { id: "b" }], ({ id }) => (id === "a" ? refused() : Promise.resolve(id)), show);
	expect(show.mock.calls).toEqual([[{ b: "b" }]]);
	await readEach([], refused, show);
	expect(show).toHaveBeenLastCalledWith({});
});
