// Assembles the onboarding review page from the shots folder (CDP page screenshots only).
//   node scripts/ademark/onboarding-shots/build-review.mjs <shots dir> <out dir>
// Copies the shots next to index.html (sibling files) and writes one dark page: contents list, numbered steps,
// a short caption each and a "what looks off" note under any screen that has one.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [shots, out] = process.argv.slice(2);
mkdirSync(join(out, "shots"), { recursive: true });

// [group, title, caption, [files], [[severity, note], ...]]
const steps = [
	[
		"Sign in",
		"First launch: sign-in",
		"What a new user sees first: the logo, one primary button and an email link. 1440x900 and 900x700.",
		["01-first-launch.png", "01n-first-launch-narrow.png"],
		[
			[
				"low",
				"No welcome or value line before the sign-in: the first screen says only 'Sign in to ytimesy'.",
			],
		],
	],
	[
		"Sign in",
		"Email sign-in form",
		"After 'Use email instead'. Narrow view shown second.",
		["02-sign-in-email.png", "02n-sign-in-email-narrow.png"],
		[
			[
				"low",
				"'Have a referral code?' is a third link style on a small form with Forgot password and Sign up all at the bottom; five different text links.",
			],
		],
	],
	[
		"Sign in",
		"Sign up form",
		"Name, email, password. Narrow view second.",
		["03-sign-up.png", "03n-sign-up-narrow.png"],
		[],
	],
	[
		"Sign in",
		"Sign up filled and a validation state",
		"Filled form, then the error state for a bad email and short password.",
		["03b-sign-up-filled.png", "03c-sign-up-validation-error.png"],
		[
			[
				"low",
				"Validation shows 'Password strength: Weak' as well as 'Must be at least 8 characters': two messages for one field.",
			],
		],
	],
	[
		"Sign in",
		"Verify email code",
		"A six digit code is typed in the app. Typing the sixth digit signs in without pressing Verify.",
		["04-verify-code.png", "04b-code-typed.png"],
		[
			[
				"medium",
				"Copy is long for a code screen: four sentences under the title ('Check your spam folder...', 'No code? If this address already has an account...', 'Wrong address?'). Move detail behind one help link or tooltip.",
			],
		],
	],
	[
		"Consent",
		"Your privacy (first signed-in screen)",
		"A modal over the empty home on first sign-in: cloud-chat training toggle (on) and usage stats toggle (off). The home behind is dimmed and already painted.",
		["05-privacy-choice.png", "05n-privacy-narrow.png"],
		[
			[
				"high",
				"'Improve ytimesy with my cloud chats' is ON by default in a modal whose only button is 'Continue'. A default-on training consent should be a visible choice, or off.",
			],
		],
	],
	[
		"Home",
		"Empty workspace home",
		"No project, Cloud selected. Sidebar and right panel start closed. Setup card is one row: Connect GitHub.",
		["06-home-empty.png", "06n-home-narrow.png"],
		[
			[
				"medium",
				"'A new version is available. Reload' shows on a first run, straight after install, and stays after a reload. In this run the web build and the dev Worker may differ, so this may be an artefact of the rehearsal stack: check on a real install.",
			],
			[
				"low",
				"The model picker reads 'Select model' next to an unlabelled dotted-circle spinner icon that never resolves on this screen.",
			],
			[
				"low",
				"The 'Pick a repository to start' headline and the 'Connect GitHub' card repeat the same ask twice.",
			],
		],
	],
	[
		"Home",
		"macOS title bar area",
		"Top 140 px of the window, sidebar closed then open. The traffic lights are native window chrome (titleBarStyle hiddenInset, position 16,16) and are not part of a page screenshot, so only the space reserved for them is visible.",
		["titlebar-sidebar-closed.png", "titlebar-sidebar-open.png"],
		[
			[
				"low",
				"With the sidebar closed the toggle sits about 140 px in to clear the traffic lights, leaving a wide empty drag strip on the left; with it open the logo is centred in the sidebar. Check at real window sizes with the lights drawn.",
			],
		],
	],
	[
		"Home",
		"Sidebar open and right panel open",
		"Sidebar: New project, Issues, Pull requests, Memory and 'No repositories connected.' Right panel: Overview with Diffs, Files, Desktop, Terminal cards.",
		["07-sidebar-open.png", "08-right-panel-open.png"],
		[
			[
				"medium",
				"The right panel offers Desktop and Terminal cards with 'Not running' and 'Workspace shell' before any project exists; both lead to an empty state that asks for a project.",
			],
			[
				"low",
				"The 'new version' banner overlaps the top right of the panel and covers the first card on some screens (step 36).",
			],
		],
	],
	[
		"Connect GitHub / add project",
		"Add repository menu",
		"The picker for a new user: 'Connect GitHub to choose repositories.' and three actions: New repo, Connect GitHub, Multi-repo. 'Connect' was NOT clicked (it opens the system browser).",
		["09-add-repository-menu.png"],
		[
			[
				"medium",
				"'Connect GitHub' appears in three places on this screen (card, popover empty state, popover footer) and again as the Multi-repo panel.",
			],
		],
	],
	[
		"Connect GitHub / add project",
		"New repo",
		"'New repo' opens a create row with Create and Cancel; it needs GitHub, so it was not submitted.",
		["10-new-repo.png"],
		[],
	],
	[
		"Connect GitHub / add project",
		"Multi-repo",
		"Multi-repo for a user without GitHub just shows the 'Connect GitHub' panel: no explanation of what multi-repo is.",
		["11-multi-repo-connect.png"],
		[
			[
				"medium",
				"The Multi-repo action leads to a generic Connect GitHub panel; its name and icon promise a different thing. Same text 'Connect GitHub' three times in one panel (title, hint, button).",
			],
		],
	],
	[
		"Connect GitHub / add project",
		"Add a project page (/onboarding)",
		"The standalone 'Add a project' page (reached by URL; 'New project' in the sidebar goes here). Ends at 'Connect GitHub', not clicked.",
		["78-onboarding-route.png"],
		[],
	],
	[
		"Settings",
		"Settings > Account",
		"A new account: email and password sign-in method, Sign out, Delete account.",
		["12-settings-account.png"],
		[
			[
				"low",
				"'Delete account / Permanent. Your GitHub repositories stay.' for an account that has no GitHub connected.",
			],
		],
	],
	[
		"Settings",
		"Settings > This computer (auto-paired)",
		"The desktop app pairs itself on first sign-in: 'Het.local, Ready, Connected'. Models: Claude Code (found on the machine, Connected), Codex (Sign in with ChatGPT), Grok (Add key), API keys.",
		[
			"16-settings-this-computer.png",
			"16b-settings-this-computer-scrolled.png",
		],
		[
			[
				"medium",
				"The row titled 'Advanced' holds a 'Turn off' button with 'Stops chats here until you turn it on again.' The label does not say what it controls (it is the on/off for this computer).",
			],
			[
				"medium",
				"Claude Code shows 'Connected' on a fresh profile because the CLI is on this machine (not because the person did anything); a first chat on it would use their own Claude plan.",
			],
			[
				"low",
				"Two different words for the same thing: 'Het.local' (computer name, taken from the OS hostname) and 'This computer'.",
			],
			[
				"low",
				"The dialog is cut at 900 px height, the Projects section is below the fold with a scrollbar only.",
			],
		],
	],
	[
		"Settings",
		"Add an API key and a Grok key",
		"'Add a key' opens four fields (OpenAI, Anthropic, Google, OpenRouter) each with its own Save. A fake key was typed and saved; row shows 'Saved in this computer's keychain'. Grok 'Add key' opens one xAI field. Codex 'Sign in with ChatGPT' was not clicked (it leaves the app).",
		[
			"34-add-api-key.png",
			"35-api-key-typed.png",
			"36-api-key-saved.png",
			"37-grok-add-key.png",
		],
		[
			[
				"low",
				"Four password fields at once, one Save each: easy to type into the wrong provider. The row header still says 'Add a key' while 'Key fields open'.",
			],
			[
				"low",
				"The key rows use a generic cube icon while the provider rows above use brand marks: two icon styles.",
			],
		],
	],
	[
		"Settings",
		"Other settings tabs",
		"Privacy, Memory, GitHub, Import, Project, Agents, Plugins, MCP servers, Usage, Referral, as a new user sees them (Archived and Support navigate away from the dialog).",
		[
			"17-settings-privacy.png",
			"18-settings-memory.png",
			"19-settings-github.png",
			"20-settings-import.png",
			"21-settings-project.png",
			"22-settings-agents.png",
			"23-settings-plugins.png",
			"24-settings-mcp-servers.png",
			"25-settings-usage.png",
			"26-settings-referral.png",
		],
		[
			[
				"medium",
				"Privacy tab carries 'Display diagnostics' switches (Lite rendering, No live updates, Static transcript) with sentences like 'Turn these on one at a time to find what crashes a tab.' These are debug options in a first-run settings page.",
			],
			[
				"medium",
				"Agents > Codex block has a three-sentence explanation ('Turn on device code sign-in in ChatGPT Settings > Security...') and 'Use accounts you own; follow each provider's terms.'",
			],
			[
				"low",
				"Import lists seven tools (Claude Code, Codex, OpenCode, Pi, Grok, Gemini CLI, Cursor) as bare buttons, all inert until GitHub is connected: 'Connect GitHub first'.",
			],
			[
				"low",
				"Memory says 'No memory storage on this server.' (rehearsal server: may be environment only).",
			],
			["low", "Project tab for a new user is just 'Add a repository first.'"],
		],
	],
	[
		"First chat",
		"Where it runs picker",
		"Cloud or this computer ('Het.local' with a green dot and 'This computer').",
		["30-where-it-runs.png"],
		[],
	],
	[
		"First chat",
		"Composer on this computer",
		"After picking this computer: 'Het.local', 'Choose a project' and a Claude Opus 5.5 model picked by itself (from the Claude Code CLI).",
		["31-this-computer-composer.png"],
		[
			[
				"medium",
				"A model is picked silently (Claude Opus 5.5 via Claude Code); the first Send would spend the person's real Claude plan without a confirmation.",
			],
			[
				"medium",
				"The 'Connect GitHub' card stays on a this-computer composer.",
			],
		],
	],
	[
		"First chat",
		"Model pickers",
		"Cloud picker (new user): a provider rail with ten logos and 'Connect this provider once to discover its models'. This-computer picker: Claude Code models 'Included in plan'; after a key is saved, Anthropic models with prices.",
		[
			"33-model-picker-cloud.png",
			"32-model-picker-computer.png",
			"48-model-picker-computer-with-key.png",
		],
		[
			[
				"medium",
				"The cloud picker's logo rail is clipped at the bottom (last logo cut) and the panel sits over the composer bottom edge.",
			],
			[
				"low",
				"Model prices appear as '$4 / $20' plus a screen-reader sentence; the unit is only in the tooltip.",
			],
		],
	],
	[
		"Project folder",
		"Project folder: pick, add, and the dead end",
		"'Add project folder' opens the native macOS folder dialog, which a page screenshot cannot show; the folder was handed in through the app's development hook. Rows list the path with Remove. 'Start a chat on this computer' says 'Local chats can run commands in your project folder.'",
		[
			"46-project-folder-added.png",
			"47-project-folder-picker.png",
			"65-two-project-folders.png",
		],
		[
			[
				"low",
				"The full folder path is shown in the row; long paths run under the Remove button.",
			],
		],
	],
	[
		"Project folder",
		"First send with a folder, a key and no GitHub project",
		"This computer + folder 'shop-app' + a model, text typed, Send: the message is refused with 'Choose a repository to start a chat.' and the headline still says 'Pick a repository to start'.",
		["49-composer-typed-git-folder.png", "50-send-error-choose-repository.png"],
		[
			[
				"high",
				"A desktop user with a local folder and an Anthropic key cannot send their first message without a GitHub repository: the composer says 'Choose a repository to start a chat.' although a folder is already chosen. The design comment says 'every chat runs in a project, and a project is a GitHub repository'. This is the biggest first-run dead end for the this-computer route.",
			],
			[
				"low",
				"The error is red text inside the composer and the 'Choose repository' link opens the cloud picker, not the folder picker.",
			],
		],
	],
	[
		"After seeding",
		"Home with a project (seeded)",
		"From here the screens use a project row added directly in the rehearsal database (acme/shop-app), since GitHub cannot be connected offline. Super agent 'shop-app' appears in the sidebar, 'Getting ready'.",
		[
			"60-home-with-project.png",
			"61-this-computer-selected-with-project.png",
			"62-computer-composer-ready.png",
		],
		[
			[
				"medium",
				"'Setup is running in another chat. You can keep working.' while 'Threads' says 'No threads yet.': the other chat is not visible. (In this run the repository cannot be cloned, so setup never finishes.)",
			],
			[
				"low",
				"The 'Super agent' superscript 2 on the Y mark is very small at 1x.",
			],
			[
				"low",
				"Suggestions ('Explain how this project is organised', ...) use British 'organised' while the rest of the UI is American.",
			],
		],
	],
	[
		"First chat",
		"First message in a computer chat, git folder",
		"Folder 'shop-app' is a git repository. Scripted model answers at once. No notice is shown for the folder (expected: it is already a repository). The chat row shows a laptop icon.",
		["63-computer-chat-in-repo-folder.png"],
		[
			[
				"medium",
				"The follow-up composer shows 'This computer / Cloud' with Cloud highlighted on a chat that runs on a computer; the chat row says 'Runs on a computer'. Contradiction, or the toggle means 'move'.",
			],
			[
				"low",
				"Placeholder 'Describe a task. Setup keeps running in the background.' is clipped to 'Setup keeps runn' when the model picker is shown.",
			],
			[
				"low",
				"Right after sending, the model picker shows 'Select model' with a blank square before it settles (loading flash).",
			],
		],
	],
	[
		"First chat",
		"First message in a computer chat, folder that is not a git repository",
		"Folder 'notes-dir' had no .git. After the first send the folder has a .git and the chat is on branch ytimesy/local-xxxx (right panel 'Het.local, path, branch').",
		[
			"66-new-chat-in-project.png",
			"67-composer-non-repo-folder.png",
			"68-notes-chat-immediately.png",
			"69-non-repo-chat-reply-1.png",
			"69-non-repo-chat-reply-2.png",
		],
		[
			[
				"high",
				"The one-line notice that ytimesy set up git in a folder that had none was NOT visible in any frame (checked immediately, at 3 s and at 7 s, and in the page text). The app created .git inside the person's folder without telling them.",
			],
			[
				"medium",
				"Pressing 'New chat in shop-app' at once adds an empty 'New session' thread to Recently finished (shop-app-3), before anything is typed; every click adds another.",
			],
			[
				"low",
				"The branch name 'ytimesy/local-d7040f5e' and the path ('/private/tmp/cla.../code/notes-dir') are shown in the card; the middle of the path is cut with an ellipsis, the folder name is the only readable part.",
			],
		],
	],
	[
		"Right panel",
		"Right panel in a computer chat: Files, Terminal, Browser",
		"Overview cards (Your computer/path/branch, Diffs, Files). The '+' menu offers Files, Diff, Pull request, Issues, Terminal, Side chat, Browser, Canvas. Files lists the folder; Terminal opens a shell in the chat's own worktree; Browser says 'Nothing open.'",
		[
			"70-panel-files-computer-chat.png",
			"71-panel-open-view.png",
			"72-panel-terminal-computer-chat.png",
			"73-panel-browser.png",
		],
		[
			[
				"medium",
				"Overview has no Terminal card for a computer chat although Terminal is in the '+' menu and works; with no project, the cloud Overview shows Terminal and Desktop cards that do not.",
			],
			[
				"low",
				"Browser tab: 'Nothing open.' with no way to open a page or hint about what it is for.",
			],
			[
				"low",
				"The 'new version' banner sits on top of the 'Your computer' card header (see the Overview shots).",
			],
		],
	],
	[
		"Right panel",
		"Right panel before any project (cloud)",
		"Files, Terminal, Desktop, Diff opened as tabs with no project (taken before the project was seeded).",
		[
			"51-panel-files.png",
			"52-panel-terminal.png",
			"53-panel-desktop.png",
			"54-panel-diffs.png",
		],
		[
			[
				"medium",
				"Files shows 'Loading files...' with nothing to load (no project): a loading state that never ends.",
			],
			[
				"low",
				"'Select a project to use the terminal.' and 'Select a project to use the desktop.' are two tabs saying the same thing; the Desktop tab opens with 'Shared desktop'.",
			],
			[
				"low",
				"Inconsistent tab names: 'Diffs' on the card, 'Diff' as the tab.",
			],
		],
	],
	[
		"Empty states",
		"Super agent first run",
		"The Super agent chat for a project: what it is and three suggestions ('What needs me?', ...).",
		["74-super-agent-first-run.png"],
		[
			[
				"medium",
				"The intro is two sentences ('I'm this project's Super agent. I keep track of its threads...') in the chat body, which is long for UI copy.",
			],
		],
	],
	[
		"Empty states",
		"Issues, Pull requests, Memory (no project, then with a project)",
		"Without a project: 'Connect a repository to a project to see its issues here.' With a project but no GitHub: 'Connect GitHub to choose repositories.' under 'Open 0 / Closed / All'. Memory: 'Memory is unavailable.' in both.",
		[
			"40-issues-empty.png",
			"41-pulls-empty.png",
			"42-memory-empty.png",
			"75-issues-with-project.png",
			"76-pulls-with-project.png",
			"77-memory-with-project.png",
		],
		[
			[
				"medium",
				"Memory shows 'Memory is unavailable.' with Blocks / Files tabs on top and no reason or action (may be this rehearsal stack, which has no memory storage).",
			],
			[
				"low",
				"With a project, Issues shows 'Open 0' counters and a 'New issue' button above an instruction to connect GitHub: it looks working and empty at the same time.",
			],
		],
	],
	[
		"Setup",
		"Setup checklist",
		"The setup card shows one step at a time: Connect GitHub. 'Hide' folds it to a 'Finish setup, 0 of 2 done' bar; opening the bar shows the same card. The other steps in the code (Choose a model, Bring your agent sessions) could not be reached while GitHub was not connected.",
		[
			"80-setup-card-github-step.png",
			"81-setup-card-after-hide.png",
			"82-setup-checklist-expanded.png",
		],
		[
			[
				"medium",
				"'0 of 2 done' with only one visible step: the person cannot see what the second step is or where.",
			],
			[
				"low",
				"'Hide' hides the card, but it returns when 'Finish setup' is pressed; there is no way to see all steps at once.",
			],
			[
				"low",
				"The same 'ytimesy works in your repositories through its GitHub app.' blurb appears in the card, the home headline area and the Add project page.",
			],
		],
	],
	[
		"Narrow",
		"Narrow window (900 x 700)",
		"Home with a project and Settings > This computer at 900 px.",
		[
			"83n-home-with-project-narrow.png",
			"84n-settings-this-computer-narrow.png",
		],
		[],
	],
	[
		"Not reachable",
		"Not captured",
		"Native menus and dialogs (File > This Computer, the folder picker, the macOS recovery-key dialog, Help and update menu, the system browser for GitHub, Google, xAI and ChatGPT sign-in) cannot be captured with page screenshots. There is no light theme: color-scheme is dark only.",
		[],
		[],
	],
];

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
let n = 0;
const toc = [];
const body = [];
let lastGroup = "";
for (const [group, title, caption, files, notes] of steps) {
	n++;
	const id = `s${n}`;
	toc.push(
		`<li><a href="#${id}">${n}. ${esc(title)}</a> <span class="g">${esc(group)}</span></li>`,
	);
	const imgs = files
		.filter((f) => existsSync(join(shots, f)))
		.map((f) => {
			copyFileSync(join(shots, f), join(out, "shots", f));
			return `<a href="shots/${f}"><img loading="lazy" src="shots/${f}" alt="${esc(title)}"><span class="f">${f}</span></a>`;
		})
		.join("");
	const off = notes.length
		? `<div class="off"><b>What looks off</b><ul>${notes
				.map(
					([sev, t]) =>
						`<li><span class="sev ${sev}">${sev}</span> ${esc(t)}</li>`,
				)
				.join("")}</ul></div>`
		: "";
	if (group !== lastGroup) body.push(`<h2 class="grp">${esc(group)}</h2>`);
	lastGroup = group;
	body.push(
		`<section id="${id}"><h3><span class="n">${n}</span> ${esc(title)}</h3><p class="cap">${esc(caption)}</p><div class="imgs">${imgs}</div>${off}</section>`,
	);
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Desktop onboarding review</title>
<style>
:root{--bg:#0b0b0c;--fg:#e8e8ea;--mut:#8d8d94;--line:#26262a;--card:#141416;--hi:#ff6b6b;--md:#f0b429;--lo:#6aa6ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:32px 20px 80px}h1{font-size:26px;margin:0 0 6px}.sub{color:var(--mut);margin:0 0 24px}
nav.toc{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 20px;margin-bottom:30px}nav.toc ol{margin:0;padding:0;list-style:none;columns:2;column-gap:32px}
nav.toc li{padding:2px 0;break-inside:avoid}nav.toc a{color:var(--fg);text-decoration:none}nav.toc a:hover{text-decoration:underline}.g{color:var(--mut);font-size:12px;margin-left:6px}
h2.grp{margin:46px 0 4px;font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:var(--mut);border-top:1px solid var(--line);padding-top:18px}
section{margin:18px 0 30px}h3{font-size:19px;margin:0 0 4px}.n{display:inline-block;min-width:28px;height:28px;line-height:28px;text-align:center;background:#232327;border-radius:14px;font-size:14px;margin-right:6px}
.cap{color:var(--mut);margin:0 0 12px;max-width:80ch}.imgs{display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start}
.imgs a{display:block;color:var(--mut);text-decoration:none;font-size:11px;flex:1 1 440px;max-width:100%}.imgs img{display:block;width:100%;height:auto;border:1px solid var(--line);border-radius:8px;background:#000}
.imgs a[href*="narrow"],.imgs a[href*="-n-"],.imgs a[href*="n-"]{flex:0 1 300px}.f{display:block;margin-top:3px}
.off{margin-top:12px;background:#1a1410;border:1px solid #3a2a1c;border-radius:10px;padding:10px 16px;max-width:900px}.off b{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:#e0b080}.off ul{margin:6px 0 0;padding-left:18px}.off li{margin:5px 0}
.sev{display:inline-block;font-size:11px;font-weight:600;padding:0 7px;border-radius:9px;color:#000;margin-right:4px;text-transform:uppercase}.sev.high{background:var(--hi)}.sev.medium{background:var(--md)}.sev.low{background:var(--lo)}
@media(max-width:700px){nav.toc ol{columns:1}}
</style></head><body><main><h1>Desktop app: what a brand-new user sees</h1>
<p class="sub">Electron desktop-try (1a1b9f4d), dark theme, 1440x900 at 2x and 900x700 for the first screens. CDP page screenshots only, scripted model, fresh profile and database. Click an image for full size.</p>
<nav class="toc"><ol>${toc.join("")}</ol></nav>${body.join("")}</main></body></html>`;
writeFileSync(join(out, "index.html"), html);
console.log(`wrote ${join(out, "index.html")} with ${n} steps`);
