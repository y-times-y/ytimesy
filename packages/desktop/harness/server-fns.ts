/** The card's server functions, answered by the harness (serve.ts). */
async function get<T>(path: string): Promise<T> {
	const response = await fetch(path);
	if (!response.ok) throw new Error(await response.text());
	return response.json() as Promise<T>;
}

export const createLocalImportFn = () => get("/harness/new-import");
export const localImportStatusFn = () => get("/harness/status");
export const cancelLocalImportFn = () => get("/harness/status");
