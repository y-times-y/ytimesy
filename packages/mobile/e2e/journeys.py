"""Drives the app on an Android emulator the way a person does, against the mock server.

    pnpm mock & pnpm start --port 8090     (with the variables in README.md)
    PHONE_HARNESS_PLATFORM=android phone-harness < e2e/journeys.py

PACKAGE=com.ytimesy.app drives an installed build instead of Expo Go, and signs
in first through the browser (e2e/android.sh, what CI runs).
ONLY=push,merge runs some journeys, REPEAT=10 each of them ten times; PART=1/4 runs the first of four parts. Each starts from a fresh server and app.
"""
import json, os, re, subprocess, threading, time, urllib.request

SHOTS = os.environ.get("SHOTS", "/tmp/ytimesy-mobile-shots")
URL = os.environ.get("APP", "exp://127.0.0.1:8090")
PACKAGE = os.environ.get("PACKAGE")
MOCK = "http://127.0.0.1:8787/__test/"
os.makedirs(SHOTS, exist_ok=True)


def adb(*args):
    return subprocess.run(["adb", *args], capture_output=True).stdout


read_screen = screen


def screen():
    """What is on screen. The reader fails while an app starts or keeps moving."""
    for _ in range(4):
        try:
            return read_screen()
        except (subprocess.TimeoutExpired, RuntimeError):
            time.sleep(1)
    return read_screen()


def server(path="state"):
    return json.load(urllib.request.urlopen(MOCK + path))


def in_view(text):
    """Text drawn between the header and the composer, not merely in the list."""
    def shown():
        items = screen()
        # A thread on a computer has no attach button: its message field stands for it.
        edge = [i["y"] - 120 for i in items if i["text"] == "Attach an image"]
        edge += [i["y"] - 60 for i in items if i["text"] in ("Ask anything", "Add a follow-up")]
        composer = edge[0] if edge else 0
        return any(text in i["text"] and 250 < i["y"] < composer for i in items)
    return until(shown, f"{text!r} in view")


def chat(title):
    return next((c for c in server()["chats"] if c["title"].startswith(title)), None)


def shot(name):
    with open(f"{SHOTS}/{name}.png", "wb") as file:
        file.write(adb("exec-out", "screencap", "-p"))


def texts():
    return [item["text"] for item in screen()]


def until(check, what, seconds=9):
    end = time.time() + seconds
    while time.time() < end:
        found = check()
        if found:
            return found
        time.sleep(0.25)
    raise AssertionError(f"never: {what}\n  on screen: {texts()}")


def see(text, seconds=9):
    return until(lambda: any(text in t for t in texts()), f"see {text!r}", seconds)


def gone(text):
    return until(lambda: not any(text in t for t in texts()), f"{text!r} gone")


def sheet(title):
    """A sheet is open and stands where it should: its title clear of the clock."""
    see(title)
    height = int(adb("shell", "wm", "size").decode().split("x")[-1])
    def clear():
        return any(i["text"] == title and i["y"] > height * 0.15 for i in screen())
    until(clear, f"the sheet {title!r} in its place")


def tap(text, last=False):
    """The control whose text or label is exactly this, else one that holds it."""
    def find():
        items = screen()
        exact = [i for i in items if i["text"] == text]
        return exact or [i for i in items if text in i["text"]]
    item = until(find, f"find {text!r}")[-1 if last else 0]
    adb("shell", "input", "tap", str(int(item["x"])), str(int(item["y"])))
    time.sleep(0.6)


def open_chat(title):
    """Taps a thread's row until its chat is there."""
    for _ in range(3):
        tap(title)
        if any("Thread actions" in t for t in texts()):
            return
    see("Thread actions")


def write(text):
    adb("shell", "input", "text", text.replace(" ", "%s"))
    time.sleep(0.4)


def compose(text):
    """Types into the composer; a draft kept from an earlier run goes first."""
    def field():
        items = screen()
        attach = next((i for i in items if i["text"] == "Attach an image"), None)
        # Right above the button; an update's line is higher, though read just before it.
        return attach and max((i for i in items if i["y"] < attach["y"] - 20), key=lambda i: i["y"])
    item = until(field, "find the composer")
    adb("shell", "input", "tap", str(int(item["x"])), str(int(item["y"])))
    time.sleep(0.8)
    if item["text"] not in ("Ask anything", "Add a follow-up"):
        adb("shell", "input", "keyevent", "KEYCODE_MOVE_END", *["KEYCODE_DEL"] * len(item["text"]))
    write(text)


def back():
    adb("shell", "input", "keyevent", "4")
    time.sleep(0.7)


def keep_ports():
    """An emulator drops its forwarded ports whenever adb reconnects to it."""
    while True:
        for port in ("8787",) if PACKAGE else ("8090", "8787"):
            adb("reverse", f"tcp:{port}", f"tcp:{port}")
        time.sleep(1)


def launch(first):
    """Opens the app from nothing, until its first screen shows `first`."""
    adb("shell", "am", "force-stop", PACKAGE or "host.exp.exponent")
    time.sleep(1)  # Opened while it is still being stopped, it never comes up.
    # Opening it again while it loads starts the load over: wait first.
    for _ in range(3):
        if PACKAGE:
            adb("shell", "am", "start", "-n", f"{PACKAGE}/.MainActivity")
        else:
            adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", URL, "host.exp.exponent")
        try:
            return see(first, 30)
        except AssertionError as error:
            missed = error
    raise missed


def sign_in():
    """A new install: the browser signs in and hands back to the app."""
    server("reset")
    adb("shell", "pm", "clear", PACKAGE)
    launch("Continue with GitHub")
    shot("signed-out")
    tap("Continue with GitHub")
    see("What should we build?", 40)
    shot("signed-in")
    permission()


def permission():
    """The first message waits for a yes; closing the question keeps what was typed."""
    compose("hello there")
    tap("Send")
    sheet("Before your first message")
    see("Help improve ytimesy")
    shot("ai-permission")
    back()
    gone("Before your first message")
    see("hello there")
    assert server()["training"] is None, "a choice was recorded without a yes"
    assert not any(c["title"].startswith("hello") for c in server()["chats"]), "sent without a yes"
    tap("Send")
    sheet("Before your first message")
    tap("Agree and send")
    until(lambda: chat("hello there"), "the message arrived")
    assert server()["training"] is True, server()["training"]
    notification_question()


def notification_question():
    """The system asks, once there is something to tell about; a yes registers the phone."""
    server("finish")
    see("send you notifications", 15)
    shot("notification-question")
    assert not server()["phone"], "registered before a yes"
    tap("Allow")
    gone("send you notifications")
    until(lambda: server()["phone"], "the phone registered")


def open_sidebar():
    tap("Open sidebar")
    see("Needs you")


def home():
    """A fresh server, and the app opened again: in a new thread, the sidebar a tap away."""
    server("reset")
    launch("What should we build?")
    shown = texts()
    assert "Ask anything" in shown, f"no composer at the start: {shown}"
    assert not any("Needs you" in t for t in shown), f"the sidebar is open at the start: {shown}"
    # A route's own name must never be a title.
    assert "index" not in shown, shown
    shot("home")
    if not STARTS_IN_CHAT:
        open_sidebar()


def question():
    tap("Answer Pick a database")
    see("Which database should orders use?")
    shot("ask")
    tap("SQLite")
    until(lambda: chat("Pick a database")["items"] > 2, "answer reached the server")
    see("Recent")


def secret():
    tap("Answer Send receipts by email")
    see("RESEND_API_KEY")
    tap("RESEND_API_KEY", last=True)
    write("re_123")
    shot("secret")
    back()
    tap("Save")
    until(lambda: any(s["name"] == "RESEND_API_KEY" for s in server()["secrets"]), "secret saved")


def push():
    tap("Release the billing fix")
    see("Push 2 commits to main on acme/web?")
    shot("push")
    tap("Push")
    see("Pushed to main (5d6e7f8)")
    shot("pushed")


def talk():
    tap("Fix flaky checkout test")
    compose("run it again")
    in_view("#128")
    shot("typing")
    tap("Send")
    see("run it again", 3)
    see("You said")
    until(lambda: chat("Fix flaky")["turnStatus"] == "completed", "turn ended")
    in_view("I ran the checks and they pass.")
    shot("replied")


def stop():
    tap("Fix flaky checkout test")
    compose("slow please")
    tap("Send")
    tap("Stop")
    until(lambda: chat("Fix flaky")["turnStatus"] == "idle", "turn stopped")
    see("Stopped")


def failed_send():
    tap("Fix flaky checkout test")
    compose("fail now")
    tap("Send")
    see("not available right now")
    see("fail now")
    shot("failed-send")


def model():
    tap("Fix flaky checkout test")
    tap("Model: GPT-6.1 Sol")
    see("Medium")  # The plan calls it "medium".
    tap("Reasoning: High")
    see("272K context")
    shot("models")
    tap("OpenRouter")
    see("Grok 4.7")
    gone("Grok 4.7 ·")
    tap("Claude, Your plan")
    shot("models-claude")
    tap("Claude Opus 5.5")
    back()
    see("Claude Opus 5.5")
    compose("hello")
    tap("Send")
    sent = until(lambda: chat("Fix flaky")["lastSend"], "message sent")
    assert chat("Fix flaky")["listedModelId"] == "claude-code/claude-opus-5-5", sent


def steps():
    tap("Fix flaky checkout test")
    tap("Edited 1 file, ran 2 commands")
    shot("steps")
    tap("checkout.test.ts")
    see("await waitFor(() => cart.ready);")
    shot("step")


def cards():
    """A reply's cards are drawn, and a helper still at work is said."""
    server("reset?cards=1")
    launch("What should we build?")
    open_sidebar()
    tap("Compare hosting plans")
    time.sleep(1.5)
    shot("waiting-for-helpers")
    # The waiting line counts seconds: the screen is read once it has gone.
    server("finish")
    time.sleep(8)  # The list, which knows of helpers, is read every few seconds.
    gone("Waiting for helpers")
    see("Choose the region.")
    assert not any("::" in t or '"type"' in t for t in texts()), "a card or marker is shown as source"
    shot("cards-end")
    for _ in range(8):
        if any(i["text"] == "Frankfurt and Ohio" and 250 < i["y"] < 1900 for i in screen()):
            break
        adb("shell", "input", "swipe", "500", "700", "500", "1500", "400")
        time.sleep(0.8)
    in_view("Frankfurt and Ohio")
    assert not any("::" in t or '"type"' in t for t in texts()), "a card or marker is shown as source"
    shot("cards")


def changes():
    open_chat("Fix flaky checkout test")
    tap("Thread actions")
    tap("Changes")
    see("1 file")
    shot("changes")


def new_thread():
    tap("Project: web")
    see("New thread in")
    tap("acme/api")
    see("Project: api")
    time.sleep(1)
    shot("new")
    write("Add a health check")
    tap("Send")
    until(lambda: chat("Add a health check"), "thread made")
    see("You said")
    see("Thread actions")
    open_sidebar()
    see("Add a health check")
    shot("sidebar-current")
    # From the sidebar, and from a thread: a new one in the same project.
    tap("New thread")
    see("What should we build?")
    see("Project: api")


def sidebar():
    """It opens by a swipe from anywhere, closes by Back, finds threads, and holds Super agent."""
    adb("shell", "input", "swipe", "540", "1000", "1000", "1000", "200")
    see("Needs you")
    time.sleep(0.5)
    shot("sidebar")
    back()
    see("What should we build?")
    gone("Needs you")
    # A small move is not a swipe; the way back is as short as the way in.
    adb("shell", "input", "swipe", "540", "1000", "640", "1000", "600")
    time.sleep(0.7)
    assert not any("Needs you" in t for t in texts()), "a small move opened the sidebar"
    adb("shell", "input", "swipe", "400", "1000", "860", "1000", "200")
    see("Needs you")
    time.sleep(0.5)
    adb("shell", "input", "swipe", "860", "1000", "400", "1000", "200")
    gone("Needs you")
    open_sidebar()
    tap("Search")
    write("router")
    gone("Pick a database")
    shot("search")
    tap("Move routes to the new router")
    see("Thread actions")
    gone("Pull requests")
    open_sidebar()  # Every thread again: the search is over.
    tap("Super agent")
    see("Thread actions")
    shot("super-agent")
    open_sidebar()
    open_chat("Fix flaky checkout test")
    # Wide code scrolls sideways under the finger, both ways: the sidebar stays shut.
    code = until(lambda: next((i for i in screen() if "expect(cart.lines" in i["text"]), None), "the code")
    y = str(int(code["y"]))
    adb("shell", "input", "swipe", "800", y, "300", y, "300")
    time.sleep(0.5)
    shot("code-scrolled")
    adb("shell", "input", "swipe", "300", y, "700", y, "300")
    time.sleep(0.7)
    assert not any("Needs you" in t for t in texts()), "scrolling code opened the sidebar"


def merge():
    tap("Pull requests")
    see("Fix flaky checkout test")
    shot("pulls")
    tap("Fix flaky checkout test")
    see("3 checks passed")
    see("Approved by sam")
    shot("pull")
    tap("Merge")
    see("Merge #128 into main?")
    tap("MERGE")
    until(lambda: server()["merged"] == [128], "merged")
    see("Merged")


def pulls():
    """A pull request read, answered, reviewed line by line, closed, and given to an agent."""
    server("reset")
    launch("What should we build?")
    open_sidebar()
    tap("Pull requests")
    see("Add dark mode toggle to settings")
    see("1 failing")
    gone("Faster product search")
    tap("Merged")
    see("Faster product search")
    tap("Open")
    tap("Add dark mode toggle to settings")
    see("1 of 3 checks failing")
    see("sam asked for changes")
    shot("pull-failing")
    tap("1 of 3 checks failing")
    tap("Run Unit tests again")
    gone("Run Unit tests again")
    shot("pull-checks")
    tap("Files")
    tap("localStorage.setItem")
    see("theme.tsx:11")
    write("Only in the browser")
    shot("pull-line")
    tap("Add to review")
    see("Review · 1")
    time.sleep(0.6)  # The sheet leaves first.
    shot("pull-files")
    tap("Review · 1")
    see("Review #131")
    shot("pull-review")
    tap("Request changes")
    tap("What should change?")
    write("See my line")
    tap("Request changes", last=True)
    until(lambda: "Only in the browser" in server()["pulls"][1]["said"], "the review")
    assert server()["pulls"][1]["reviews"][-1] == ["test-person", "CHANGES_REQUESTED"]
    tap("Pull request actions")
    tap("Comment")
    see("Comment on #131")
    write("Thanks")
    tap("Comment", last=True)
    until(lambda: server()["pulls"][1]["said"][-1] == "Thanks", "the comment")
    back()
    tap("Round cart prices once")
    see("Conflicts with main")
    tap("Fix with an agent")
    see("Fix pull request #133")
    shot("pull-thread")
    open_sidebar()
    tap("Pull requests")
    tap("Round cart prices once")
    see("Fix PR #133")
    tap("Pull request actions")
    tap("Close pull request")
    see("Close #133?")
    tap("CLOSE")
    until(lambda: next(p for p in server()["pulls"] if p["number"] == 133)["state"] == "closed", "closed")
    back()
    # Someone else's, and nothing wrong with it: approved and merged at once.
    tap("Show stock on the product page")
    see("No review yet")
    shot("pull-approve")
    tap("Approve and merge")
    see("Approve and merge #135 into main?")
    tap("APPROVE AND MERGE")
    until(lambda: server()["merged"] == [135], "merged")
    assert server()["pulls"][-1]["reviews"] == [["test-person", "APPROVED"]]
    see("Merged")
    back()
    back()


def issues():
    """Every project's issues: read, answered, written, closed, and given to an agent."""
    server("reset")
    launch("What should we build?")
    open_sidebar()
    tap("Issues")
    see("Cart total ignores the discount")
    gone("Typo on the pricing page")
    shot("issues")
    tap("Closed")
    see("Typo on the pricing page")
    tap("Open")
    tap("New issue")
    tap("Title")
    write("Slow search")
    tap("Create issue")
    see("#141")
    tap("Issue actions")
    tap("Close as done")
    until(lambda: server()["issues"][0]["closed"] == "completed", "closed")
    back()
    tap("Cart total ignores the discount")
    see("Same on my phone.")
    shot("issue")
    tap("Issue actions")
    tap("Comment")
    see("Comment on #140")
    write("On it")
    tap("Comment", last=True)
    see("On it")
    tap("Start an agent")
    see("Work on issue #140")
    shot("issue-thread")
    open_sidebar()
    tap("Issues")
    tap("Cart total ignores the discount")
    see("Open thread")
    back()
    back()


def memory():
    """What the agents remember: found, added, changed, forgotten, and turned off."""
    server("reset")
    launch("What should we build?")
    open_sidebar()
    tap("Memory")
    see("Use pnpm, not npm")
    see("Releases go out from main")
    shot("memory")
    tap("New memory")
    write("Write tests first")
    tap("Save")
    see("Write tests first")
    tap("Prefers short replies")
    see("Applies to")
    shot("memory-line")
    tap("Forget")
    see("Forget this?")
    tap("FORGET")
    gone("Prefers short replies")
    assert "Prefers" not in server()["memories"]["personal/notes.md"]
    tap("Remember across threads", last=True)
    until(lambda: server()["memoryMode"] == "off", "memory is off")
    back()


def machine():
    """How large a thread's machine is: picked for a new one, made larger at work."""
    server("reset")
    launch("What should we build?")
    tap("Machine size: Medium, 4 CPUs · 8 GB")
    see("8 CPUs · 16 GB")
    shot("machine")
    tap("Large, 4 CPUs · 16 GB")
    see("Machine size: Large, 4 CPUs · 16 GB")
    compose("Speed up the tests")
    tap("Send")
    until(lambda: any(chat.get("machineSize") == "large" for chat in server()["chats"]), "made large")
    tap("Machine size: Large, 4 CPUs · 16 GB")
    tap("Ultra, 8 CPUs · 16 GB")
    until(lambda: any(chat.get("machineSize") == "extra-large" for chat in server()["chats"]), "made larger")
    see("Machine size: Ultra, 8 CPUs · 16 GB")
    shot("machine-thread")


def project_settings():
    """A project's secrets, machines, network and pushes, all set from the phone."""
    server("reset")
    launch("What should we build?")
    open_sidebar()
    tap("Settings")
    tap("Project settings")
    see("acme/web")
    see("Full internet")
    see("Ready")
    shot("project")
    tap("Allow pushes to main without asking", last=True)
    until(lambda: server()["directPush"] is True, "pushes allowed")

    tap("Secrets")
    see("STRIPE_SECRET_KEY")
    see("Shared with all projects")
    shot("secrets")
    tap("Add secret")
    see("Runtime secret")
    write("resend-api key")
    see("RESEND_API_KEY")
    tap("Value")
    write("re_12345678")
    shot("secret-new")
    back()  # Puts the keyboard away.
    tap("Save secret")
    until(lambda: any(s["name"] == "RESEND_API_KEY" and s["kind"] == "runtime" and s["hint"].endswith("5678") for s in server()["secrets"]), "added")
    see("5678")
    assert not any("re_12345678" in t for t in texts()), "the value is on screen"
    tap("MAIL_FROM")
    see("Replace value")
    shot("secret-menu")
    tap("Replace value")
    see("Replaces the current value.")
    tap("Value")
    write("shop@acme.dev")
    back()
    tap("Replace", last=True)
    until(lambda: any(s["name"] == "MAIL_FROM" and s["kind"] == "environment" and s["hint"].endswith(".dev") for s in server()["secrets"]), "replaced, still a setting")
    see(".dev")
    tap("STRIPE_SECRET_KEY")
    tap("Remove")
    see("Remove STRIPE_SECRET_KEY?")
    tap("REMOVE")
    gone("STRIPE_SECRET_KEY")
    assert not any(s["name"] == "STRIPE_SECRET_KEY" for s in server()["secrets"])
    tap("NPM_TOKEN")
    tap("Remove")
    see("No project will have it")
    tap("REMOVE")
    gone("Shared with all projects")
    back()

    tap("Machine size")
    tap("Large, 4 CPUs · 16 GB")
    until(lambda: server()["sizes"][0] == "large", "the project's size")
    see("Large")

    tap("Internet access")
    tap("Allowlist only")
    tap("Allowed domains", last=True)
    write("not_a_domain")
    back()
    tap("Save")
    see("is not a domain")
    assert server()["network"]["mode"] == "full"
    shot("network")
    tap("not_a_domain")
    adb("shell", "input", "keyevent", "KEYCODE_MOVE_END", *["KEYCODE_DEL"] * 14)
    write("api.resend.com")
    back()
    tap("Save")
    until(lambda: server()["network"] == {"mode": "allowlist", "domains": ["api.resend.com"]}, "the allowlist")
    back()
    see("Allowlist only")


def machine_setup():
    """A setup that failed says why, is tried again, and an agent can redo it."""
    server("reset?setup=failed")
    launch("What should we build?")
    open_sidebar()
    tap("Settings")
    tap("Project settings")
    see("Failed")
    tap("Machine setup")
    see("ERR_PNPM_FETCH_401")
    shot("setup-failed")
    tap("Retry")
    see("Environment ready")
    shot("setup")
    tap("Rerun setup")
    until(lambda: chat("Set up"), "the setup's thread")
    see("Set up project")
    assert not any("The machine already cloned it" in t for t in texts()), "the whole request is shown"
    shot("setup-thread")


def preview():
    """The app an agent built, seen on the phone: asked for, opened, shared."""
    open_chat("Fix flaky checkout test")
    tap("Thread actions")
    tap("Preview")
    see("Only reachable inside the machine")
    shot("preview-none")
    tap("Ask the agent to run it")
    until(lambda: server()["app"]["running"], "the agent was asked")
    see("You said")
    tap("Thread actions")
    tap("Preview")
    see("Port 3000")
    shot("preview")
    tap("Share port 3000")
    tap("Share a public link")
    see("Anyone with the link can open the app.")
    tap("SHARE", last=True)
    until(lambda: server()["app"]["shareUrl"], "shared")
    see("share.example.test")  # The system's share sheet.
    back()
    see("Anyone with the link")
    tap("Open")
    until(lambda: server()["app"]["opened"] > 0, "app opened", 40)


def terminal():
    """A shell on the thread's machine: typing, deleting, Ctrl and Enter."""
    ran = lambda: (server().get("terminal") or {}).get("ran", [])
    open_chat("Fix flaky checkout test")
    tap("Thread actions")
    tap("Terminal")
    until(lambda: server().get("terminal"), "terminal connected", 30)
    time.sleep(1.5)
    write("echo hellp")
    adb("shell", "input", "keyevent", "67")
    write("o")
    adb("shell", "input", "keyevent", "66")
    until(lambda: ran() == ["echo hello"], "the line was run")
    time.sleep(1.5)
    shot("terminal")
    assert b"mInputShown=true" in adb("shell", "dumpsys", "input_method"), "Enter closed the keyboard"
    tap("Ctrl")
    write("c")
    until(lambda: ran() == ["echo hello", "^C"], "Ctrl and C")
    tap("Control C")
    until(lambda: ran()[-2:] == ["^C", "^C"], "the ^C key")
    write("echo x")
    adb("shell", "input", "keyevent", "67")
    write("y")
    adb("shell", "input", "keyevent", "66")
    until(lambda: ran()[-1] == "echo y", "the next line was run")


def older():
    tap("Move routes to the new router")
    see("Route 60 now uses the new router.")
    shot("long")
    for _ in range(9):
        adb("shell", "input", "swipe", "540", "700", "540", "1900", "90")
        time.sleep(0.5)
    seen = [int(n) for t in texts() for n in re.findall(r"Route (\d+) now", t)]
    assert seen and max(seen) < 50, f"older turns did not load: {seen}"
    shot("older")


def archive():
    tap("Upgrade dependencies")
    see("The model stopped responding.")
    shot("error")
    tap("Thread actions")
    tap("Archive")
    until(lambda: chat("Upgrade dependencies") is None, "archived")
    see("What should we build?")
    open_sidebar()
    gone("Upgrade dependencies")
    # And back again.
    tap("Settings")
    tap("Archived")
    see("api · 29 days left")
    shot("archived")
    tap("Restore")
    until(lambda: chat("Upgrade dependencies") is not None, "restored")
    see("Nothing archived")
    back()
    see("Upgrade dependencies")


def queued():
    """A message behind a running turn, taken back to be changed."""
    tap("Add dark mode toggle")
    compose("and in blue")
    tap("Queue message")
    see("Queued")
    see("Send now")
    shot("queued")
    tap("Queued message actions")
    tap("Edit")
    gone("Queued")
    see("and in blue")
    tap("Queue message")
    until(lambda: chat("Add dark mode toggle")["waiting"] == 1, "it waits")
    tap("Send now")
    shot("sending-now")
    until(lambda: chat("Add dark mode toggle")["waiting"] == 0, "the agent took it")
    # The working line counts seconds: the screen is read once it has gone.
    server("finish")
    gone("Sending now")
    in_view("and in blue")


def computer():
    """Threads on the person's computer: allowed there, read, answered, begun."""
    server("reset?computer=ask")
    launch("What should we build?")
    open_sidebar()
    see("Allow it there if asked", 20)
    shot("computer-asks")
    server("computer?allow=yes")
    see("Speed up the shop page", 20)
    gone("Allow it there if asked")
    see("Tidy my notes")
    shot("computer-listed")
    tap("Speed up the shop page")
    in_view("It loads every product image at once")
    assert not any("Attach an image" in t for t in texts()), "a computer takes text only"
    shot("computer-thread")
    see("shop · MacBook")
    # Its terminal is on the computer: the menu says so, and opens nothing.
    tap("Thread actions")
    see("Open these in ytimesy on MacBook")
    tap("Terminal")
    see("Open these in ytimesy on MacBook")
    shot("computer-menu")
    back()
    gone("Open these in ytimesy on MacBook")
    adb("shell", "input", "tap", *composer_at())
    time.sleep(0.8)
    write("and the cart")
    tap("Send")
    see("and the cart", 4)
    in_view("I ran the checks and they pass.")
    shot("computer-replied")
    tap("New thread")
    see("What should we build?")
    adb("shell", "input", "tap", *composer_at())
    time.sleep(0.8)
    write("make a banner")
    tap("Send")
    in_view("You said")
    until(lambda: chat("make a banner"), "the thread is on the computer")


def composer_at():
    """Where to tap to type, on a thread with no attach button."""
    def field():
        return next((i for i in screen() if i["text"] in ("Ask anything", "Add a follow-up")), None)
    item = until(field, "find the composer")
    return str(int(item["x"])), str(int(item["y"]))


def computer_off():
    """It says so, its open thread stays, and it comes back by itself."""
    server("reset?computer=on")
    launch("What should we build?")
    open_sidebar()
    see("Speed up the shop page", 20)
    tap("Tidy my notes")
    see("Sorted by month.")
    server("computer?mode=off")
    see("Reconnecting", 25)
    see("Sorted by month.")
    tap("Open sidebar")
    see("Off, or ytimesy is not open there", 30)
    gone("Speed up the shop page")
    shot("computer-off")
    server("computer?mode=on")
    see("Speed up the shop page", 45)


def computer_denied():
    server("reset?computer=ask")
    launch("What should we build?")
    open_sidebar()
    see("Allow it there if asked", 20)
    server("computer?allow=no")
    see("Not allowed. Tap to ask again", 20)
    server("computer?allow=ask")
    tap("MacBook")
    see("Allow it there if asked", 20)
    server("computer?allow=yes")
    see("Speed up the shop page", 20)


def setup():
    """A brand-new account, with no computer: GitHub, a new repository, a plan, and a first message."""
    server("reset?account=new")
    launch("No projects yet")
    shot("setup-empty")
    tap("New project")
    see("On GitHub, choose All repositories so new ones show up here too.")
    shot("setup-github")
    tap("Connect GitHub", last=True)
    # One press: linking the account and installing the app follow each other.
    see("Or open a repository", 40)
    assert server()["githubConnected"], "GitHub's answer did not reach the server"
    shot("setup-repositories")
    tap("Project name")
    write("My first app")
    see("Makes My-first-app, private")
    shot("setup-create")
    tap("Create")
    until(lambda: server()["projects"] == ["test-person/My-first-app"], "repository made")
    see("Project: My-first-app")
    tap("Connect an AI plan to send")  # The keyboard is up.
    sheet("AI plans")
    shot("setup-plans")
    tap("Connect ChatGPT")
    see("WXYZ-1234")
    see("Turn on device code sign-in")
    shot("setup-code")
    tap("Get a new code")
    see("WXYZ-5678")
    gone("WXYZ-1234")
    tap("Copy code and open ChatGPT")
    until(lambda: server()["plans"] == ["codex"] or any("Code accepted" in t for t in texts()), "ChatGPT's page", 40)
    back()
    see("Connected", 20)
    shot("setup-connected")
    back()
    gone("AI plans")
    see("Model: GPT-6.1 Sol")
    gone("Connect an AI plan to send")
    compose("Build the first page")
    tap("Send")
    see("You said")
    shot("setup-first-reply")


def add_project():
    """Another repository from a chat, and what is refused is said."""
    tap("Project: web")
    tap("New project")
    see("Add acme/docs")
    gone("Add acme/api")  # Already a project.
    shot("add-project")
    tap("Add test-person/notes")
    see("Project: notes")
    assert "test-person/notes" in server()["projects"], server()["projects"]
    tap("Model:")
    sheet("Model")
    for _ in range(3):  # The first pulls the sheet up, the next scroll its list.
        adb("shell", "input", "swipe", "540", "1900", "540", "700", "200")
        time.sleep(0.6)
    tap("Connect a plan")
    see("AI plans")
    until(lambda: sum("Connected" in t for t in texts()) == 2, "two plans connected")
    tap("Connect Grok")
    see("WXYZ-1234")
    shot("plans")


def files():
    """A thread's files, from a folder and by name, on a machine that was asleep."""
    server("reset?machine=asleep")
    launch("What should we build?")
    open_sidebar()
    open_chat("Fix flaky checkout test")
    tap("Thread actions")
    tap("Files")
    tap("src")
    see("server/routes")
    shot("files")
    tap("src/cart.ts")
    see("export const total", 15)  # The machine starts first.
    shot("file")
    tap("File actions")
    tap("Mention in the thread")
    see("`src/cart.ts`")
    tap("Thread actions")
    tap("Files")
    tap("Find a file")
    write("orders")
    tap("src/server/routes/orders.ts")
    see("listOrders")


def refused_message():
    """A message the server refuses inside its answer: said, kept, and nothing lost."""
    server("reset")
    launch("What should we build?")
    open_sidebar()
    open_chat("Fix flaky checkout test")
    compose("please refuse this")
    tap("Send")
    see("A turn is already running.")
    see("please refuse this")
    see("Added an assertion on the total")


def asleep_changes():
    """What changed, on a machine that was asleep: it is started, never waited for in silence."""
    server("reset?machine=asleep")
    launch("What should we build?")
    open_sidebar()
    open_chat("Fix flaky checkout test")
    tap("Thread actions")
    tap("Changes")
    see("checkout.test.ts", 15)


def approve_creation():
    """GitHub has yet to let ytimesy create repositories: asked once, then the project is made."""
    server("reset?creation=ask")
    launch("What should we build?")
    tap("Project: ")  # Whichever the journey before left open.
    tap("New project")
    tap("Project name")
    write("Side idea")
    tap("Create")
    see("Permission approved", 40)
    back()
    until(lambda: "test-person/Side-idea" in server()["projects"], "project made on coming back", 20)
    see("Project: Side-idea")


def made_on_github():
    """Made on GitHub's own page, and not yet one ytimesy may use: it says so, and opens it once it may."""
    server("reset?creation=no")
    launch("What should we build?")
    tap("Project: ")
    tap("New project")
    tap("Project name")
    write("Dads app")
    tap("Create")
    time.sleep(6)  # GitHub's page.
    back()
    see("see Dads-app yet. Choose it under Repository access on GitHub.", 30)
    shot("made-hidden")
    server("made?name=Dads-app")
    tap("Choose on GitHub")
    see("Code accepted", 40)
    back()
    until(lambda: "test-person/Dads-app" in server()["projects"], "project opened on coming back", 20)
    see("Project: Dads-app")


def settings():
    tap("Settings")
    see("test@example.test")
    see("Help improve ytimesy")
    tap("Help improve ytimesy", last=True)
    see("Help improve ytimesy?")
    tap("TURN ON")
    until(lambda: server()["training"] is True, "the choice reached the server")
    tap("Help improve ytimesy", last=True)
    until(lambda: server()["training"] is False, "turned off again")
    shot("settings")
    tap("Sign out")
    see("Sign out of ytimesy?")
    tap("SIGN OUT")
    see("Continue with GitHub")
    gone("Continue with Apple")  # Only on an iPhone or iPad.
    shot("sign-in")


def notifications():
    """The phone registers by itself, and a switch reaches the server."""
    if not PACKAGE:
        return  # Expo Go has no push on Android.
    until(lambda: server()["phone"], "the phone registered")
    assert server()["phone"]["finished"] is True, server()["phone"]
    tap("Settings")
    see("Your agent is waiting for you")
    shot("notifications")
    tap("Your agent is done", last=True)
    until(lambda: server()["phone"]["finished"] is False, "the switch reached the server")
    assert server()["phone"]["needsYou"] is True, server()["phone"]
    tap("Agents at work", last=True)
    until(lambda: server()["phone"]["working"] is False, "the agents switch reached the server")


def delete_account():
    tap("Settings")
    see("Delete account")  # In sight as Settings opens, without scrolling.
    shot("settings-foot")
    tap("Delete account")
    see("Your GitHub repositories stay.")
    tap("Delete my account")  # Nothing typed yet: it must do nothing.
    assert server()["deletions"] == 0, "deleted without the confirmation"
    tap("Confirmation")
    write("test@example.test")
    shot("delete-account")
    tap("Delete my account")
    see("could not be stopped. Try again.")  # The server's own reason, and still signed in.
    tap("Delete my account")
    see("Continue with GitHub")
    assert server()["deletions"] == 2, server()["deletions"]


def update():
    """A newer app is offered over the message box until closed, and in the sidebar; without one, nothing is said."""
    if not PACKAGE:
        return  # Expo Go has no build of its own.
    assert not {"Update ytimesy", "Update available"} & set(texts()), "an update was offered without one"
    server("reset?newer=1")
    launch("What should we build?")
    see("Update available")
    shot("update-line")
    tap("Close")
    gone("Update available")
    launch("What should we build?")
    time.sleep(3)  # The app has asked again by now.
    assert "Update available" not in texts(), "a closed update line came back"
    open_sidebar()
    see("Update ytimesy")
    shot("update")


def app_update():
    """A small update arrives by itself; a broken one never keeps the app from opening."""
    if not PACKAGE:
        return
    def start():
        adb("shell", "am", "force-stop", PACKAGE)
        time.sleep(1)
        adb("shell", "am", "start", "-n", f"{PACKAGE}/.MainActivity")
    def running():
        return adb("shell", "pidof", PACKAGE).strip()
    server("reset?update=good")
    launch("What should we build?")
    see("Update ready", 30)
    shot("update-ready")
    compose("kept words down to the last letter")
    tap("Restart")
    see("What should we ship?", 30)
    see("kept words down to the last letter")
    shot("update-running")

    # Fails before its first screen: back to the last one that worked, for good,
    # and again when the next one is just as broken.
    for _ in range(2):
        server("reset?update=early")
        launch("What should we ship?")
        see("Update ready", 30)
        for _ in range(2):
            start()
            see("What should we ship?", 30)
            time.sleep(3)
            assert running(), "the app closed on a broken update"
        assert "Update ready" not in texts(), "a broken update was offered again"

    # Fails once it is on screen: the app closes, and repairs itself from the next one.
    server("reset?update=late")
    launch("What should we ship?")
    see("Update ready", 30)
    start()
    until(running, "the app started")
    until(lambda: not running(), "the broken update closed the app", 30)
    server("reset?update=good")
    for _ in range(3):
        start()
        time.sleep(10)
        if running() and any("What should we ship?" in t for t in texts()):
            break
    see("What should we ship?")
    time.sleep(4)
    assert running(), "the repaired app closed"
    told = [e["message"] for e in server()["errors"]]
    assert any("after the first screen" in m for m in told), told
    server("reset")
    adb("shell", "pm", "clear", PACKAGE)  # The others test the app as built.


def crash():
    """A crash is told to us when the app opens again, without anything of the person's."""
    if not PACKAGE:
        return
    server("reset?crash=1")
    adb("shell", "am", "force-stop", PACKAGE)
    time.sleep(1)
    adb("shell", "am", "start", "-n", f"{PACKAGE}/.MainActivity")
    until(lambda: adb("shell", "pidof", PACKAGE).strip(), "the app started")
    until(lambda: not adb("shell", "pidof", PACKAGE).strip(), "the app crashed", 30)
    server("reset")
    launch("What should we build?")
    told = until(lambda: [e for e in server()["errors"] if e["kind"] == "phone-fatal"], "the crash was told")
    assert "The journey's crash" in told[-1]["message"], told
    assert set(told[-1]) == {"kind", "message", "stack", "build", "platform"}, told


JOURNEYS = [question, secret, push, talk, stop, failed_send, model, steps, cards, changes, new_thread, setup, sidebar, add_project, approve_creation, made_on_github, files, queued, computer, computer_off, computer_denied, asleep_changes, refused_message, merge, pulls, issues, memory, machine, project_settings, machine_setup, preview, terminal, older, archive, notifications, update, app_update, crash, settings, delete_account]
threading.Thread(target=keep_ports, daemon=True).start()
part, parts = map(int, os.environ.get("PART", "1/1").split("/"))
JOURNEYS = JOURNEYS[part - 1 :: parts]
if PACKAGE:
    JOURNEYS.insert(0, sign_in)
only = [name for name in os.environ.get("ONLY", "").split(",") if name]
# These begin on the first screen; the others on the sidebar's list.
FROM_CHAT = (new_thread, sidebar, add_project)
# These end signed out; an installed build then signs in through the browser again.
SIGNS_OUT = (settings, delete_account, app_update)
signed_out = False
if only:
    JOURNEYS = [j for j in JOURNEYS if j is sign_in or j.__name__ in only]
JOURNEYS = [j for j in JOURNEYS for _ in range(1 if j is sign_in else int(os.environ.get("REPEAT") or 1))]
failures = 0
for journey in JOURNEYS:
    started = time.time()
    try:
        STARTS_IN_CHAT = journey in FROM_CHAT
        if signed_out and PACKAGE:
            sign_in()
        signed_out = journey in SIGNS_OUT
        if journey not in (sign_in, setup):  # It starts from an account of its own.
            home()
        journey()
        print(f"PASS {journey.__name__} ({time.time() - started:.0f}s)", flush=True)
    except Exception as error:
        failures += 1
        shot(f"FAIL-{journey.__name__}")
        print(f"FAIL {journey.__name__}: {error}", flush=True)
print("all passed" if not failures else f"{failures} failed")
raise SystemExit(1 if failures else 0)
