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
	["info", "#5b9cf5", "#2563eb"],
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

/** Every CSS variable the kit sets in a frame (what a guide may name). */
export const CANVAS_KIT_VARIABLES: readonly string[] = [
	...TOKENS.map(([name]) => `--yt-${name}`),
	"--yt-radius",
	"--yt-font",
	"--yt-mono",
];

export type CanvasTheme = {
	readonly mode: "dark" | "light";
	/** Token name to a CSS color; only known names and plain color text are used. */
	readonly vars?: Readonly<Record<string, string>>;
};

/** A color the kit accepts from the app (hex, rgb(), hsl(), oklch(), a keyword). */
const COLOR =
	/^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9a-z%.,/\s-]{1,80}\)|[a-z]{3,20})$/i;

/**
 * The theme message the app sends a canvas. Every token is in it: the app's
 * value where it has one, else the kit's own for the mode. A frame made in
 * dark mode and told "light" with only the app's few colours would keep its
 * dark surfaces, accents and chart colours.
 */
export function canvasThemeMessage(theme: CanvasTheme) {
	const set: Record<string, string> = {};
	for (const [name, value] of Object.entries(theme.vars ?? {}))
		if (CANVAS_THEME_KEYS.includes(name) && COLOR.test(value.trim()))
			set[name] = value.trim();
	const light = theme.mode === "light";
	const vars: Record<string, string> = {};
	for (const [name, dark, bright] of TOKENS)
		vars[name] = set[name] ?? (light ? bright : dark);
	return { type: `${CHANNEL}theme`, mode: theme.mode, vars };
}

function tokenBlock(theme: CanvasTheme) {
	const set = canvasThemeMessage(theme).vars;
	return TOKENS.map(([name]) => `--yt-${name}:${set[name]}`).join(";");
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
.yt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:16px}
.yt-card{box-sizing:border-box;background:var(--yt-surface);border:1px solid var(--yt-border);border-radius:var(--yt-radius);padding:16px 18px;box-shadow:inset 0 1px 0 color-mix(in srgb,var(--yt-text) 4%,transparent)}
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
.yt-chip.good{color:var(--yt-good)}.yt-chip.bad{color:var(--yt-bad)}.yt-chip.warn{color:var(--yt-warn)}.yt-chip.accent{color:var(--yt-accent)}.yt-chip.info{color:var(--yt-info)}
.yt-pill{--t:var(--yt-muted);display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;min-height:20px;padding:3px 9px 3px 8px;border:1px solid color-mix(in srgb,var(--t) 30%,transparent);border-radius:12px;background:color-mix(in srgb,var(--t) 13%,transparent);color:color-mix(in srgb,var(--t) 80%,var(--yt-text));font-size:11.5px;font-weight:500;line-height:1.3;white-space:normal;overflow-wrap:anywhere}
.yt-pill:before{content:"";flex:none;width:6px;height:6px;border-radius:50%;background:var(--t)}
.yt-pill.good{--t:var(--yt-good)}.yt-pill.bad{--t:var(--yt-bad)}.yt-pill.warn{--t:var(--yt-warn)}.yt-pill.info{--t:var(--yt-info)}.yt-pill.neutral{--t:var(--yt-muted)}
.yt-kv{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:2px 12px}
.yt-kv>:first-child{color:var(--yt-muted);font-size:11px;font-weight:500;letter-spacing:.06em;text-transform:uppercase}
.yt-kv>:last-child{margin-left:auto;text-align:right;overflow-wrap:anywhere}
.yt-scroll{max-width:100%;overflow-x:auto}
:where(img,svg,video,canvas){max-width:100%}
.yt-mono{font-family:var(--yt-mono);font-variant-numeric:tabular-nums}
.yt-num{font-variant-numeric:tabular-nums}
.yt-table tbody tr:hover td{background:color-mix(in srgb,var(--yt-text) 4%,transparent)}
.yt-spark{display:block;width:100%;height:32px;overflow:visible}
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
var uid=0;
function grad(svg,k,top,bot){var id="ytg"+(++uid),g=el("linearGradient",{id:id,x1:0,x2:0,y1:0,y2:1},svg.defs||(svg.defs=el("defs",{},svg)));
[[0,top],[1,bot]].forEach(function(p){var s=el("stop",{offset:p[0]},g);s.style.stopColor=color(k);s.style.stopOpacity=p[1]});return"url(#"+id+")"}
function spark(host,v,o){o=o||{};host.textContent="";var W=120,H=32,P=3,min=Math.min.apply(null,v),max=Math.max.apply(null,v),r=max-min||1,
pts=v.map(function(y,i){return[P+(W-2*P)*i/Math.max(1,v.length-1),P+(H-2*P)*(1-(y-min)/r)]}),svg=el("svg",{viewBox:"0 0 "+W+" "+H,preserveAspectRatio:"none",class:"yt-spark",role:"img","aria-label":o.label||"trend"});
var c=o.color||"var(--yt-c1)",d=pts.map(function(p,i){return(i?"L":"M")+p[0].toFixed(1)+" "+p[1].toFixed(1)}).join("");
var id="yts"+(++uid),g=el("linearGradient",{id:id,x1:0,x2:0,y1:0,y2:1},el("defs",{},svg));
[[0,.3],[1,0]].forEach(function(p){var s=el("stop",{offset:p[0]},g);s.style.stopColor=c;s.style.stopOpacity=p[1]});
el("path",{d:d+"L"+pts[pts.length-1][0]+" "+H+"L"+pts[0][0]+" "+H+"Z",fill:"url(#"+id+")"},svg);
el("path",{d:d,fill:"none",stroke:c,"stroke-width":1.75,"stroke-linejoin":"round","stroke-linecap":"round","vector-effect":"non-scaling-stroke"},svg);
var e=pts[pts.length-1];el("circle",{cx:e[0],cy:e[1],r:2.4,fill:c,"vector-effect":"non-scaling-stroke"},svg);host.appendChild(svg);return host}
function legend(host,names){if(names.length<2)return;var d=document.createElement("div");d.className="yt-legend";names.forEach(function(n,i){var s=document.createElement("span");var b=document.createElement("i");b.style.background=color(i);s.appendChild(b);s.appendChild(document.createTextNode(n));d.appendChild(s)});host.appendChild(d)}
function axes(svg,w,h,l,t,r,b,max,ticks){for(var i=0;i<=ticks;i++){var v=max*i/ticks,y=t+(h-t-b)*(1-i/ticks);el("line",{x1:l,x2:w-r,y1:y,y2:y,stroke:i?"var(--yt-border)":"var(--yt-muted)","stroke-opacity":i?1:.45},svg);var x=el("text",{x:l-8,y:y+4,"text-anchor":"end"},svg);x.textContent=fmt(v)}}
function chart(host,spec){
host.classList.add("yt-chart");host.textContent="";
var type=spec.type||"bar",series=spec.series||[{name:"",y:spec.y||[]}],x=spec.x||series[0].y.map(function(_,i){return String(i+1)});
var W=640,H=280,L=44,T=22,R=12,B=28,svg=el("svg",{viewBox:"0 0 "+W+" "+H,role:"img","aria-label":spec.title||"chart"});host.appendChild(svg);
if(type==="donut"){var vals=series[0].y,sum=vals.reduce(function(a,v){return a+v},0)||1,a0=-Math.PI/2,cx=H/2,R0=H/2-8,r0=R0*.62;
vals.forEach(function(v,i){var a1=a0+v/sum*2*Math.PI,lg=a1-a0>Math.PI?1:0,p=function(r,a){return(cx+r*Math.cos(a))+" "+(cx+r*Math.sin(a))};
el("path",{d:"M"+p(R0,a0)+"A"+R0+" "+R0+" 0 "+lg+" 1 "+p(R0,a1)+"L"+p(r0,a1)+"A"+r0+" "+r0+" 0 "+lg+" 0 "+p(r0,a0)+"Z",fill:color(i)},svg);a0=a1});
svg.setAttribute("viewBox","0 0 "+H+" "+H);svg.style.maxWidth=H+"px";legend(host,x);return host}
var all=[];series.forEach(function(s){all=all.concat(s.y)});var max=nice(Math.max.apply(null,all.concat([0])));
axes(svg,W,H,L,T,R,B,max,4);var pw=(W-L-R),ph=(H-T-B),step=pw/x.length;
x.forEach(function(lab,i){var t=el("text",{x:L+step*(i+.5),y:H-8,"text-anchor":"middle"},svg);t.textContent=lab});
if(type==="line"){series.forEach(function(s,k){var d=s.y.map(function(v,i){return(i?"L":"M")+(L+step*(i+.5))+" "+(T+ph*(1-v/max))}).join("");
if(series.length===1)el("path",{d:d+"L"+(L+step*(s.y.length-.5))+" "+(T+ph)+"L"+(L+step*.5)+" "+(T+ph)+"Z",fill:grad(svg,k,.28,0)},svg);
el("path",{d:d,fill:"none",stroke:color(k),"stroke-width":2.25,"stroke-linejoin":"round","stroke-linecap":"round"},svg);
var pk=s.y.indexOf(Math.max.apply(null,s.y));s.y.forEach(function(v,i){if(i!==pk&&i!==s.y.length-1)return;var cx=L+step*(i+.5),cy=T+ph*(1-v/max);el("circle",{cx:cx,cy:cy,r:3.5,fill:"var(--yt-surface)",stroke:color(k),"stroke-width":2},svg);
if(series.length<4){var t=el("text",{x:cx,y:cy-10,"text-anchor":"middle"},svg);t.textContent=fmt(v);t.style.fill="var(--yt-text)";t.style.fontWeight=600}})})}
else{var n=series.length,bw=Math.min(40,step*.62/n),gap=2;series.forEach(function(s,k){s.y.forEach(function(v,i){var h=ph*v/max,cx=L+step*(i+.5)-(n*bw+(n-1)*gap)/2+k*(bw+gap);
el("rect",{x:cx,y:T+ph-h,width:bw,height:Math.max(h,0),rx:4,fill:grad(svg,k,1,.55)},svg);
var t=el("text",{x:cx+bw/2,y:T+ph-h-6,"text-anchor":"middle"},svg);t.textContent=fmt(v);t.style.fill="var(--yt-text)";t.style.fontWeight=600})})}
legend(host,series.map(function(s){return s.name||""}).filter(Boolean));return host}
window.yt={chart:chart,spark:spark,fmt:fmt};
function auto(){var list=document.querySelectorAll("[data-yt-chart]"),i;for(i=0;i<list.length;i++){try{chart(list[i],JSON.parse(list[i].getAttribute("data-yt-chart")))}catch(e){}}
list=document.querySelectorAll("[data-yt-spark]");for(i=0;i<list.length;i++){try{spark(list[i],JSON.parse(list[i].getAttribute("data-yt-spark")),{color:list[i].getAttribute("data-yt-color")||void 0})}catch(e){}}}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",auto);else auto();
})();
`;

/** The message an inline card's frame sends its parent with its content height. */
export const CANVAS_HEIGHT_MESSAGE = `${CHANNEL}height`;

/** The height in a frame's height message, or null for any other message. */
export function frameHeightMessage(data: unknown): number | null {
	return frameReport(data)?.height ?? null;
}

/** A frame's height message with its overflow flag, or null for any other message. */
export function frameReport(data: unknown): FrameReport | null {
	const message = data as {
		type?: unknown;
		height?: unknown;
		overflow?: unknown;
	} | null;
	if (!message || message.type !== CANVAS_HEIGHT_MESSAGE) return null;
	const height = message.height;
	if (typeof height !== "number" || !Number.isFinite(height) || height < 0)
		return null;
	return {
		height: Math.min(Math.ceil(height), 100_000),
		overflow: message.overflow === true,
	};
}

/**
 * What an inline card changes in the kit: nothing may overflow the frame by
 * construction (border-box, shrinking children, wrapping text), a default page
 * padding, and the `yt-fit` fallback the bootstrap turns on for a document
 * that still overflows. Zero-specificity rules, so the document's own win.
 */
const K = ':where(html:not([data-yt-kit="off"]))';
const INLINE_CSS = `${K} :where(*,*::before,*::after){box-sizing:border-box;min-width:0}
${K} :where(body){padding:16px;overflow-wrap:break-word}
.yt-page{max-width:none;padding:0;gap:16px}
.yt-fit,.yt-fit *{overflow-wrap:anywhere;max-width:100%}
.yt-fit *:not(pre):not(code){white-space:normal!important}
.yt-fit :where(div,section,header,footer,nav,ul,ol,p){flex-wrap:wrap}`;

/** The message an inline card's frame sends its parent: height, and whether the content is wider than the frame. */
export type FrameReport = { height: number; overflow: boolean };

/**
 * Inline cards only: reports the document's content height (and whether it
 * is still wider than the frame after the `yt-fit` fallback) to the parent,
 * on load, on every resize and when fonts settle. The parent checks the
 * sender and clamps the numbers.
 */
const RESIZE_SCRIPT = `
(function(){var up=window.parent;if(!up||up===window)return;var last="",T="${CHANNEL}height",d=document.documentElement,fit=false;
function wide(){return d.scrollWidth>d.clientWidth+1}
function send(){if(wide()&&!fit){fit=true;d.classList.add("yt-fit")}
var r=d.getBoundingClientRect().height,v=Math.ceil(Math.max(r,d.scrollHeight>d.clientHeight+1?d.scrollHeight:0)),o=wide(),k=v+":"+o;
if(k===last)return;last=k;up.postMessage({type:T,height:v,overflow:o},"*")}
var live=false;
function go(){if(live)return;live=true;send();if(window.ResizeObserver){var o=new ResizeObserver(send);o.observe(d);if(document.body)o.observe(document.body)}}
function ready(){var loaded=document.readyState==="complete",fonts=!(document.fonts&&document.fonts.ready);
function check(){if(loaded&&fonts)go()}
if(!loaded)window.addEventListener("load",function(){loaded=true;check()});
if(!fonts)document.fonts.ready.then(function(){fonts=true;check()});
window.setTimeout(go,3000);check()}
ready();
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
export function canvasKitHead(
	theme: CanvasTheme = { mode: "dark" },
	options: { inline?: boolean } = {},
): string {
	const font = `"Inter Variable","Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif`;
	const mono = `ui-monospace,SFMono-Regular,Menlo,monospace`;
	return `<style id="ytimesy-kit">:root{${tokenBlock(theme)};--yt-scheme:${theme.mode};--yt-radius:10px;--yt-font:${font};--yt-mono:${mono}}${CSS}${options.inline ? INLINE_CSS : ""}</style><script>${THEME_SCRIPT}${CHART_SCRIPT}${options.inline ? RESIZE_SCRIPT : ""}</script>`;
}

/**
 * What the canvas tool's description tells the model about the kit: short,
 * the names only. Exported for the tool description and its test.
 */
export const CANVAS_KIT_GUIDE =
	'Every page starts with a built-in kit that matches the chat (dark or light, following the app): write plain HTML, no CSS needed. Variables --yt-bg, --yt-surface, --yt-border, --yt-text, --yt-text-2, --yt-muted, --yt-accent, --yt-good, --yt-bad, --yt-warn, --yt-info, --yt-c1..c6 (chart colors). Classes: yt-page (padded column), yt-card, yt-grid, yt-row, yt-stack, yt-stat (yt-stat-value, yt-stat-label, yt-delta up|down), yt-table, yt-pill and yt-chip (good|bad|warn|info|neutral), yt-kv (label left, value right), yt-scroll (wide tables), yt-btn (primary), yt-input, yt-label, yt-muted, yt-mono, yt-num. Sparkline: <div data-yt-spark=\'[3,5,4,8]\'></div>. Charts: <div data-yt-chart=\'{"type":"bar","x":["A","B"],"series":[{"name":"Sales","y":[3,5]}]}\'></div> (type bar, line or donut; offline, no library needed). A fully custom page sets <html data-yt-kit="off"> and its own CSS.';
