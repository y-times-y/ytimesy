/**
 * The base kit every canvas document starts with (canvasDocument): the app's
 * design tokens as CSS variables (set before the first paint, and changed live
 * when the app's theme changes, through a message from the app), a type scale,
 * a few layout classes (card, grid, stat, table, chip, button) and a small
 * offline chart helper. A model's plain HTML then looks like the chat around
 * it with no styling effort.
 *
 * Everything is offline (inline CSS and script under CANVAS_CSP). The kit
 * styles only `:where()` selectors and `.yt-*` classes, so any rule in the
 * document wins over it; `<html data-yt-kit="off">` removes the base styles
 * for a fully custom page (the variables stay).
 */

/** The prefix of every message between the app and a canvas (canvas-annotation.ts). */
const CHANNEL = "ytimesy-canvas:";

/** The kit's variables: name (without `--yt-`) and its dark and light value. */
const TOKENS = [
	["bg", "#080808", "#ffffff"],
	["surface", "#141414", "#f6f6f6"],
	["surface-2", "#1c1c1c", "#ececec"],
	["border", "#ffffff17", "#0000001a"],
	["text", "#ededed", "#171717"],
	["text-2", "#ababab", "#525252"],
	["muted", "#858585", "#737373"],
	["accent", "#3b82f6", "#2563eb"],
	["good", "#46b546", "#15803d"],
	["bad", "#dc5a5a", "#b91c1c"],
	["warn", "#d9a441", "#a16207"],
	["c1", "#5b9cf5", "#2563eb"],
	["c2", "#3fb8a5", "#0f766e"],
	["c3", "#e0a43a", "#b45309"],
	["c4", "#9b7ef0", "#6d28d9"],
	["c5", "#e0607e", "#be123c"],
	["c6", "#5fbf6f", "#15803d"],
] as const;

/** The names the app may set on a canvas's theme (without the prefix). */
export const CANVAS_THEME_KEYS: readonly string[] = TOKENS.map(
	([name]) => name,
);

export type CanvasTheme = {
	readonly mode: "dark" | "light";
	/** Token name to a CSS color; only known names and plain color text are used. */
	readonly vars?: Readonly<Record<string, string>>;
};

/** A color the kit accepts from the app (hex, rgb(), hsl(), oklch(), a keyword). */
const COLOR =
	/^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9a-z%.,/\s-]{1,80}\)|[a-z]{3,20})$/i;

/** The theme message the app sends a canvas, or null for anything else. */
export function canvasThemeMessage(theme: CanvasTheme) {
	const vars: Record<string, string> = {};
	for (const [name, value] of Object.entries(theme.vars ?? {}))
		if (CANVAS_THEME_KEYS.includes(name) && COLOR.test(value.trim()))
			vars[name] = value.trim();
	return { type: `${CHANNEL}theme`, mode: theme.mode, vars };
}

function tokenBlock(theme: CanvasTheme) {
	const set = canvasThemeMessage(theme).vars;
	const light = theme.mode === "light";
	return TOKENS.map(
		([name, dark, bright]) =>
			`--yt-${name}:${set[name] ?? (light ? bright : dark)}`,
	).join(";");
}

const CSS = `
:where(html:not([data-yt-kit="off"])){color-scheme:var(--yt-scheme,dark)}
:where(html:not([data-yt-kit="off"])) :where(body){margin:0;background:var(--yt-bg);color:var(--yt-text);font:14px/1.55 var(--yt-font);-webkit-font-smoothing:antialiased}
:where(html:not([data-yt-kit="off"])) :where(h1,h2,h3,h4,p){margin:0}
:where(html:not([data-yt-kit="off"])) :where(h1){font-size:28px;line-height:1.2;font-weight:650;letter-spacing:-.02em}
:where(html:not([data-yt-kit="off"])) :where(h2){font-size:20px;line-height:1.3;font-weight:600;letter-spacing:-.01em}
:where(html:not([data-yt-kit="off"])) :where(h3){font-size:15px;line-height:1.4;font-weight:600}
:where(html:not([data-yt-kit="off"])) :where(a){color:var(--yt-accent)}
:where(html:not([data-yt-kit="off"])) :where(code,pre,kbd){font-family:var(--yt-mono);font-size:.9em}
.yt-page{box-sizing:border-box;max-width:1100px;margin:0 auto;padding:32px;display:flex;flex-direction:column;gap:20px}
.yt-stack{display:flex;flex-direction:column;gap:12px}
.yt-row{display:flex;flex-wrap:wrap;align-items:center;gap:12px}
.yt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
.yt-card{box-sizing:border-box;background:var(--yt-surface);border:1px solid var(--yt-border);border-radius:var(--yt-radius);padding:16px 18px}
.yt-lead{color:var(--yt-text-2);font-size:15px}
.yt-muted{color:var(--yt-muted);font-size:12px}
.yt-label{color:var(--yt-muted);font-size:11px;font-weight:500;letter-spacing:.06em;text-transform:uppercase}
.yt-divider{height:1px;background:var(--yt-border);border:0;margin:4px 0}
.yt-stat{display:flex;flex-direction:column;gap:4px}
.yt-stat-value{font-size:30px;line-height:1.1;font-weight:650;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.yt-stat-label{color:var(--yt-muted);font-size:12px}
.yt-delta{font-size:12px;font-weight:550;color:var(--yt-muted)}
.yt-delta.up,.yt-good{color:var(--yt-good)}
.yt-delta.down,.yt-bad{color:var(--yt-bad)}
.yt-table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}
.yt-table th{padding:8px 12px;text-align:left;color:var(--yt-muted);font-size:11px;font-weight:550;letter-spacing:.05em;text-transform:uppercase;border-bottom:1px solid var(--yt-border)}
.yt-table td{padding:9px 12px;border-bottom:1px solid var(--yt-border)}
.yt-table tr:last-child td{border-bottom:0}
.yt-table .num{text-align:right}
.yt-chip{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border:1px solid var(--yt-border);border-radius:999px;background:var(--yt-surface-2);color:var(--yt-text-2);font-size:12px;font-weight:500}
.yt-chip.good{color:var(--yt-good)}.yt-chip.bad{color:var(--yt-bad)}.yt-chip.warn{color:var(--yt-warn)}.yt-chip.accent{color:var(--yt-accent)}
.yt-btn{display:inline-flex;align-items:center;justify-content:center;height:34px;padding:0 14px;border:1px solid var(--yt-border);border-radius:8px;background:var(--yt-surface-2);color:var(--yt-text);font:500 13px/1 var(--yt-font);cursor:pointer}
.yt-btn.primary{background:var(--yt-accent);border-color:transparent;color:#fff}
.yt-input{box-sizing:border-box;height:36px;width:100%;padding:0 12px;border:1px solid var(--yt-border);border-radius:8px;background:var(--yt-surface);color:var(--yt-text);font:14px var(--yt-font)}
.yt-chart{width:100%}
.yt-chart svg{display:block;width:100%;height:auto;overflow:visible}
.yt-chart text{fill:var(--yt-muted);font:11px var(--yt-font)}
.yt-legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin-top:8px;color:var(--yt-text-2);font-size:12px}
.yt-legend i{display:inline-block;width:9px;height:9px;margin-right:6px;border-radius:3px}
`;

/**
 * The offline chart helper: `yt.chart(element, spec)` draws inline SVG from a
 * spec shaped like an inline artifact's (`type` bar, line or donut; `x` labels;
 * `series` of `{name, y}`), and every element with `data-yt-chart='<spec
 * json>'` is drawn on load. Colors are the kit's `--yt-c1..c6`.
 */
const CHART_SCRIPT = `
(function(){
var NS="http://www.w3.org/2000/svg";
function el(n,a,p){var e=document.createElementNS(NS,n);for(var k in a)e.setAttribute(k,a[k]);if(p)p.appendChild(e);return e}
function nice(max){var p=Math.pow(10,Math.floor(Math.log10(max||1))),n=max/p;return(n<=1?1:n<=2?2:n<=5?5:10)*p}
function fmt(v){return Math.abs(v)>=1e6?+(v/1e6).toFixed(1)+"M":Math.abs(v)>=1e4?+(v/1e3).toFixed(1)+"k":String(+v.toFixed(2))}
function color(i){return"var(--yt-c"+(i%6+1)+")"}
function legend(host,names){if(names.length<2)return;var d=document.createElement("div");d.className="yt-legend";names.forEach(function(n,i){var s=document.createElement("span");var b=document.createElement("i");b.style.background=color(i);s.appendChild(b);s.appendChild(document.createTextNode(n));d.appendChild(s)});host.appendChild(d)}
function axes(svg,w,h,l,t,r,b,max,ticks){for(var i=0;i<=ticks;i++){var v=max*i/ticks,y=t+(h-t-b)*(1-i/ticks);el("line",{x1:l,x2:w-r,y1:y,y2:y,stroke:"var(--yt-border)"},svg);var x=el("text",{x:l-8,y:y+4,"text-anchor":"end"},svg);x.textContent=fmt(v)}}
function chart(host,spec){
host.classList.add("yt-chart");host.textContent="";
var type=spec.type||"bar",series=spec.series||[{name:"",y:spec.y||[]}],x=spec.x||series[0].y.map(function(_,i){return String(i+1)});
var W=640,H=280,L=44,T=12,R=12,B=28,svg=el("svg",{viewBox:"0 0 "+W+" "+H,role:"img","aria-label":spec.title||"chart"});host.appendChild(svg);
if(type==="donut"){var vals=series[0].y,sum=vals.reduce(function(a,v){return a+v},0)||1,a0=-Math.PI/2,cx=H/2,R0=H/2-8,r0=R0*.62;
vals.forEach(function(v,i){var a1=a0+v/sum*2*Math.PI,lg=a1-a0>Math.PI?1:0,p=function(r,a){return(cx+r*Math.cos(a))+" "+(cx+r*Math.sin(a))};
el("path",{d:"M"+p(R0,a0)+"A"+R0+" "+R0+" 0 "+lg+" 1 "+p(R0,a1)+"L"+p(r0,a1)+"A"+r0+" "+r0+" 0 "+lg+" 0 "+p(r0,a0)+"Z",fill:color(i)},svg);a0=a1});
svg.setAttribute("viewBox","0 0 "+H+" "+H);svg.style.maxWidth=H+"px";legend(host,x);return host}
var all=[];series.forEach(function(s){all=all.concat(s.y)});var max=nice(Math.max.apply(null,all.concat([0])));
axes(svg,W,H,L,T,R,B,max,4);var pw=(W-L-R),ph=(H-T-B),step=pw/x.length;
x.forEach(function(lab,i){var t=el("text",{x:L+step*(i+.5),y:H-8,"text-anchor":"middle"},svg);t.textContent=lab});
if(type==="line"){series.forEach(function(s,k){var d=s.y.map(function(v,i){return(i?"L":"M")+(L+step*(i+.5))+" "+(T+ph*(1-v/max))}).join("");
el("path",{d:d,fill:"none",stroke:color(k),"stroke-width":2.5,"stroke-linejoin":"round","stroke-linecap":"round"},svg);
s.y.forEach(function(v,i){el("circle",{cx:L+step*(i+.5),cy:T+ph*(1-v/max),r:3.5,fill:color(k)},svg)})})}
else{var n=series.length,bw=Math.min(56,step*.7/n),gap=2;series.forEach(function(s,k){s.y.forEach(function(v,i){var h=ph*v/max,cx=L+step*(i+.5)-(n*bw+(n-1)*gap)/2+k*(bw+gap);
el("rect",{x:cx,y:T+ph-h,width:bw,height:Math.max(h,0),rx:4,fill:color(k)},svg);
var t=el("text",{x:cx+bw/2,y:T+ph-h-6,"text-anchor":"middle"},svg);t.textContent=fmt(v);t.style.fill="var(--yt-text-2)"})})}
legend(host,series.map(function(s){return s.name||""}).filter(Boolean));return host}
window.yt={chart:chart,fmt:fmt};
function auto(){var list=document.querySelectorAll("[data-yt-chart]");for(var i=0;i<list.length;i++){try{chart(list[i],JSON.parse(list[i].getAttribute("data-yt-chart")))}catch(e){}}}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",auto);else auto();
})();
`;

/** Applies the app's theme to a canvas, now and on every later message. */
const THEME_SCRIPT = `
(function(){var up=window.parent;if(!up||up===window)return;var P="${CHANNEL}",root=document.documentElement;
window.addEventListener("message",function(e){if(e.source!==up)return;var m=e.data;if(!m||m.type!==P+"theme")return;
root.style.setProperty("--yt-scheme",m.mode==="light"?"light":"dark");
var v=m.vars||{};for(var k in v)if(/^[a-z0-9-]{1,12}$/.test(k)&&typeof v[k]==="string")root.style.setProperty("--yt-"+k,v[k]);});
})();
`;

/** The style, theme and chart elements put at the top of a canvas document. */
export function canvasKitHead(theme: CanvasTheme = { mode: "dark" }): string {
	const font = `"Inter Variable","Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif`;
	const mono = `ui-monospace,SFMono-Regular,Menlo,monospace`;
	return `<style id="ytimesy-kit">:root{${tokenBlock(theme)};--yt-scheme:${theme.mode};--yt-radius:10px;--yt-font:${font};--yt-mono:${mono}}${CSS}</style><script>${THEME_SCRIPT}${CHART_SCRIPT}</script>`;
}

/**
 * What the canvas tool's description tells the model about the kit: short,
 * the names only. Exported for the tool description and its test.
 */
export const CANVAS_KIT_GUIDE =
	'Every page starts with a built-in kit that matches the chat (dark or light, following the app): write plain HTML, no CSS needed. Variables --yt-bg, --yt-surface, --yt-border, --yt-text, --yt-text-2, --yt-muted, --yt-accent, --yt-good, --yt-bad, --yt-c1..c6 (chart colors). Classes: yt-page (padded column), yt-card, yt-grid, yt-row, yt-stack, yt-stat (yt-stat-value, yt-stat-label, yt-delta up|down), yt-table, yt-chip (good|bad|warn), yt-btn (primary), yt-input, yt-label, yt-muted. Charts: <div data-yt-chart=\'{"type":"bar","x":["A","B"],"series":[{"name":"Sales","y":[3,5]}]}\'></div> (type bar, line or donut; offline, no library needed). A fully custom page sets <html data-yt-kit="off"> and its own CSS.';
