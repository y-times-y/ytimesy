/** Settings › This computer's server functions, answered by the harness (local-serve.mts). */
async function call<T>(path: string, data?: unknown): Promise<T> {
	const response = await fetch(path, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(data ?? {}),
	});
	if (!response.ok) throw new Error(await response.text());
	return response.json() as Promise<T>;
}

type Input = { readonly data?: unknown };

export const pairLocalDeviceFn = (input: Input) =>
	call("/harness/pair", input.data);
export const renewLocalDeviceFn = (input: Input) =>
	call("/harness/pair", input.data);
export const localDevicesFn = () => call("/harness/devices");
export const removeLocalDeviceFn = (input: Input) =>
	call("/harness/remove", input.data);
export const setRemoteStartsFn = () =>
	Promise.resolve({ updated: true });
export const chatPlacementFn = () =>
	call("/harness/placement");
export const moveChatToCloudFn = () => call("/harness/move");
