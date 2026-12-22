/** What the scene can call: the events a mod gets from the app, sent here by the page. */
const SCENE_EVENTS = `<script>(()=>{const on={};window.ytimesy={on:(name,fn)=>{(on[name]??=[]).push(fn);return Promise.resolve()},threads:{list:async()=>[]}};addEventListener("message",e=>{for(const fn of on[e.data?.world]??[])fn({chatId:"demo"})})})()</script>`;

/** A look's scene with its own scripts written into it, for a frame that can reach nothing. */
export function sceneDocument(files: Record<string, string>) {
	return (files["scene.html"] ?? "")
		.replace(
			/<script src="([^"]+)"><\/script>/g,
			(_, name: string) =>
				`<script>${(files[name] ?? "").replace(/<\/script/gi, "<\\/script")}</script>`,
		)
		.replace("<head>", () => `<head>${SCENE_EVENTS}`);
}
