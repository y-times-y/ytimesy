import XCTest

/// The app used as a person uses it, against `mock-server/server.mjs` with no
/// session given: the first journey signs in through the browser sheet.
final class Journeys: XCTestCase {
	private let app = XCUIApplication(bundleIdentifier: "host.exp.Exponent")
	private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
	private let server = "http://127.0.0.1:8797/__test/"

	override func setUpWithError() throws {
		continueAfterFailure = false
		_ = try read("reset")
		app.terminate()
		XCUIDevice.shared.press(.home)  // A simulator left alone locks itself.
		usleep(700_000)
		XCUIDevice.shared.system.open(URL(string: "exp://127.0.0.1:8091")!)
		let open = springboard.buttons["Open"]
		if open.waitForExistence(timeout: 3) { open.tap() }
		XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
	}

	override func tearDown() {
		let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
		shot.name = name
		shot.lifetime = .keepAlways
		add(shot)
	}

	private func read(_ path: String) throws -> [String: Any] {
		let data = try Data(contentsOf: URL(string: server + path)!)
		return try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
	}

	private func chat(_ title: String) throws -> [String: Any]? {
		(try read("state")["chats"] as? [[String: Any]])?.first { $0["title"] as? String == title }
	}

	private func element(_ label: String) -> XCUIElement {
		app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
	}

	private func id(_ identifier: String) -> XCUIElement {
		app.descendants(matching: .any)[identifier].firstMatch
	}

	private func see(_ label: String, _ timeout: TimeInterval = 12) {
		XCTAssertTrue(element(label).waitForExistence(timeout: timeout), "never saw \(label)")
	}

	/// On the sidebar's list, signed in: through the sign-in page when the app asks.
	/// On an iPad the list is already beside the thread, its foot under the keyboard.
	private func openSidebar() {
		if UIDevice.current.userInterfaceIdiom == .pad { return hideKeyboard() }
		id("open-sidebar").tap()
	}

	/// The iPad's keyboard has its own key for it.
	private func hideKeyboard() {
		let hide = app.keyboards.buttons["Hide keyboard"]
		if hide.exists { hide.tap() }
		usleep(800_000)
	}

	private func arrive() {
		let github = id("sign-in-github")
		let menu = id("open-sidebar")
		let end = Date().addingTimeInterval(40)
		while Date() < end, !github.exists, !menu.exists, !id("open-settings").exists { usleep(300_000) }
		if github.exists {
			github.tap()
			allowBrowser()
		}
		see("What should we build?", 20)
		// On an iPad the list is already beside the thread.
		if menu.exists { menu.tap() }
		XCTAssertTrue(id("open-settings").waitForExistence(timeout: 10))
		usleep(700_000)
		XCTAssertTrue(id("open-settings").isHittable, "the sidebar did not open")
	}

	private func keep(_ name: String) {
		usleep(700_000)
		let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
		shot.name = name
		shot.lifetime = .keepAlways
		add(shot)
	}

	/// The system asks before a browser sheet that may sign someone in.
	private func allowBrowser() {
		let go = springboard.buttons["Continue"]
		XCTAssertTrue(go.waitForExistence(timeout: 10), "the system asks before the browser sheet")
		go.tap()
	}

	private func compose(_ text: String) {
		let field = id("composer-input")
		XCTAssertTrue(field.waitForExistence(timeout: 10))
		field.tap()
		// A tap while the sidebar still slides away goes to the sidebar.
		if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
		field.typeText(text)
	}

	/// The first message after a sign-in waits for a yes to the AI companies.
	private func send() {
		id("send-button").tap()
		let agree = id("agree-and-send")
		guard agree.waitForExistence(timeout: 3) else { return }
		XCTAssertTrue(id("training-choice").waitForExistence(timeout: 5), "no training choice in the question")
		keep("ai-permission")
		agree.tap()
		XCTAssertTrue(agree.waitForNonExistence(timeout: 10), "the question stayed open")
	}

	func test1SignInAndOut() throws {
		arrive()
		id("open-settings").tap()
		see("test@example.test")
		id("sign-out").tap()
		app.alerts.buttons["Sign out"].tap()
		XCTAssertTrue(id("sign-in-github").waitForExistence(timeout: 10))
		XCTAssertTrue(app.buttons["Continue with Apple"].exists, "no Apple button")
		arrive()
	}

	func test2SendAndReadTheReply() throws {
		arrive()
		element("Fix flaky checkout test").tap()
		compose("run it again")
		XCTAssertTrue(id("send-button").isHittable, "the keyboard covers Send")
		send()
		let reply = element("I ran the checks and they pass.")
		XCTAssertTrue(reply.waitForExistence(timeout: 12))
		usleep(800_000)
		XCTAssertLessThan(reply.frame.maxY, id("composer-input").frame.minY, "the reply is under the composer")
		XCTAssertEqual(try chat("Fix flaky checkout test")?["turnStatus"] as? String, "completed")
	}

	/// The system asks after the first message; then a switch reaches the server.
	func test2bNotifications() throws {
		arrive()
		element("Fix flaky checkout test").tap()
		compose("run it again")
		send()
		let allow = springboard.buttons["Allow"]
		if allow.waitForExistence(timeout: 6) { allow.tap() }
		let end = Date().addingTimeInterval(10)
		while Date() < end, !(try read("state")["phone"] is [String: Any]) { usleep(200_000) }
		XCTAssertNotNil(try read("state")["phone"] as? [String: Any], "the phone did not register")
		openSidebar()
		XCTAssertTrue(id("open-settings").waitForExistence(timeout: 10))
		usleep(700_000)
		id("open-settings").tap()
		see("Your agent is waiting for you")
		id("notify-finished").tap()
		usleep(1_500_000)
		let phone = try read("state")["phone"] as? [String: Any]
		XCTAssertEqual(phone?["finished"] as? Bool, false)
		XCTAssertEqual(phone?["needsYou"] as? Bool, true)
	}

	func test3AnswerFromTheList() throws {
		arrive()
		element("Answer Pick a database").tap()
		see("Which database should orders use?")
		element("SQLite").tap()
		let end = Date().addingTimeInterval(8)
		while Date() < end, (try chat("Pick a database")?["items"] as? Int ?? 0) < 3 { usleep(200_000) }
		XCTAssertGreaterThan(try chat("Pick a database")?["items"] as? Int ?? 0, 2)
	}

	func test4ApproveAPush() throws {
		arrive()
		element("Release the billing fix").tap()
		see("Push 2 commits to main on acme/web?")
		app.buttons["Push"].firstMatch.tap()
		see("Pushed to main (5d6e7f8)")
	}

	func test5MergeAPullRequest() throws {
		arrive()
		id("open-pulls").tap()
		id("pull-128").tap()
		see("Unit tests")
		id("merge").tap()
		app.alerts.buttons["Merge"].tap()
		see("Merged")
		XCTAssertEqual(try read("state")["merged"] as? [Int], [128])
	}

	/// A brand-new account, with no computer: GitHub, a new repository, a plan, a first message.
	func test6SetUpFromNothing() throws {
		arrive()
		_ = try read("reset?account=new")
		app.terminate()
		XCUIDevice.shared.system.open(URL(string: "exp://127.0.0.1:8091")!)
		see("No projects yet", 40)
		keep("setup-1-empty")
		app.buttons["New project"].firstMatch.tap()
		XCTAssertTrue(id("connect-github").waitForExistence(timeout: 10))
		keep("setup-2-github")
		id("connect-github").tap()
		allowBrowser()
		XCTAssertTrue(id("project-name").waitForExistence(timeout: 20))
		keep("setup-3-repositories")
		let name = id("project-name")
		name.tap()
		name.typeText("My first app")
		keep("setup-4-create")
		id("create-repository").tap()
		XCTAssertTrue(id("send-blocked").waitForExistence(timeout: 15))
		XCTAssertEqual(try read("state")["projects"] as? [String], ["test-person/My-first-app"])
		keep("setup-5-blocked")
		id("send-blocked").tap()
		XCTAssertTrue(id("connect-codex").waitForExistence(timeout: 10))
		keep("setup-6-plans")
		id("connect-codex").tap()
		see("WXYZ-1234")
		keep("setup-7-code")
		app.buttons["Get a new code"].firstMatch.tap()
		see("WXYZ-5678")
		app.buttons["Copy code and open ChatGPT"].firstMatch.tap()
		// The page approves the code; the app closes it by itself.
		see("Connected", 20)
		keep("setup-8-connected")
		app.swipeDown(velocity: .fast)
		compose("Build the first page")
		send()
		see("I ran the checks and they pass.")
		keep("setup-9-reply")
	}

	/// The app an agent built, seen on the phone: asked for, then opened.
	func test7PreviewTheApp() throws {
		arrive()
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("chat-menu").waitForExistence(timeout: 10))
		id("chat-menu").tap()
		app.buttons["Preview"].firstMatch.tap()
		XCTAssertTrue(id("start-app").waitForExistence(timeout: 10))
		keep("setup-p1-none")
		id("start-app").tap()
		see("I ran the checks and they pass.")
		id("chat-menu").tap()
		app.buttons["Preview"].firstMatch.tap()
		XCTAssertTrue(id("open-3000").waitForExistence(timeout: 10))
		keep("setup-p2-running")
		id("open-3000").tap()
		see("Hello from your app", 20)
		keep("setup-p3-app")
	}

	/// A shell on the thread's machine: typing, deleting, Ctrl and Enter.
	func test8Terminal() throws {
		arrive()
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("chat-menu").waitForExistence(timeout: 10))
		id("chat-menu").tap()
		app.buttons["Terminal"].firstMatch.tap()
		XCTAssertTrue(id("terminal-screen").waitForExistence(timeout: 10))
		sleep(2)  // Typed with no tap first: the field has the keyboard by itself.
		app.typeText("echo hellp")
		app.typeText(XCUIKeyboardKey.delete.rawValue)
		app.typeText("o\n")
		keep("setup-t1-terminal")
		XCTAssertEqual(try ran(), ["echo hello"])
		app.buttons["Ctrl"].firstMatch.tap()
		app.typeText("c")
		app.buttons["Control C"].firstMatch.tap()
		usleep(700_000)
		XCTAssertEqual(try ran(), ["echo hello", "^C", "^C"])
		app.typeText("echo x")
		app.typeText(XCUIKeyboardKey.delete.rawValue)
		app.typeText("y\n")
		usleep(700_000)
		XCTAssertEqual(try ran().last, "echo y")
		keep("setup-t2-control")
	}

	/// The model: how hard it thinks by a drag, another source, a model from it.
	func test9Models() throws {
		arrive()
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("model-button").waitForExistence(timeout: 10))
		id("model-button").tap()
		XCTAssertTrue(id("level-high").waitForExistence(timeout: 10))
		keep("setup-m1-models")
		let low = id("level-low").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
		id("level-medium").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: low)
		see("Low")
		id("level-high").tap()
		XCTAssertTrue(app.staticTexts["High"].waitForExistence(timeout: 3))
		id("source-claude").tap()
		id("model-claude-code/claude-opus-5-5").tap()
		keep("setup-m2-claude")
		app.swipeDown(velocity: .fast)
		see("Model: Claude Opus 5.5")
	}

	/// ytimesy may not create repositories yet: approved once, the project is made.
	func test10ApproveCreatingRepositories() throws {
		arrive()
		_ = try read("reset?creation=ask")
		id("sidebar-new-thread").tap()
		XCTAssertTrue(id("choose-project").waitForExistence(timeout: 10))
		id("choose-project").tap()
		XCTAssertTrue(id("add-project").waitForExistence(timeout: 10))
		id("add-project").tap()
		XCTAssertTrue(id("project-name").waitForExistence(timeout: 10))
		id("project-name").tap()
		id("project-name").typeText("Side idea")
		keep("setup-n1-name")
		id("create-repository").tap()
		see("Permission approved", 20)
		app.buttons["Done"].firstMatch.tap()
		let end = Date().addingTimeInterval(15)
		while Date() < end, !(try projects().contains("test-person/Side-idea")) { usleep(300_000) }
		XCTAssertTrue(try projects().contains("test-person/Side-idea"))
		usleep(900_000)
		keep("setup-n2-made")
	}

	/// A reply's cards are drawn, and a helper still at work is said.
	func test19Cards() throws {
		arrive()
		_ = try read("reset?cards=1")
		XCTAssertTrue(element("Compare hosting plans").waitForExistence(timeout: 20))
		element("Compare hosting plans").tap()
		XCTAssertTrue(id("waiting-for-helpers").waitForExistence(timeout: 10))
		see("Choose the region.")
		keep("setup-c1-cards-end")
		app.swipeDown()
		keep("setup-c2-cards")
		app.swipeDown()
		app.swipeDown()
		see("Frankfurt and Ohio")
		XCTAssertFalse(element("::finished").exists, "a marker is shown as source")
		XCTAssertFalse(element("\"type\"").exists, "a card is shown as source")
		keep("setup-c3-cards-top")
	}

	/// A project's secrets, its machines and what they reach, set from the phone.
	func test20ProjectSettings() throws {
		arrive()
		id("open-settings").tap()
		XCTAssertTrue(element("Project settings").waitForExistence(timeout: 10))
		element("Project settings").tap()
		see("Full internet")
		keep("setup-s1-project")
		id("project-secrets").tap()
		see("STRIPE_SECRET_KEY")
		keep("setup-s2-secrets")
		id("add-secret").tap()
		XCTAssertTrue(id("secret-name").waitForExistence(timeout: 10))
		id("secret-name").tap()
		id("secret-name").typeText("RESEND_API_KEY")
		id("secret-value").tap()
		id("secret-value").typeText("re_12345678")
		keep("setup-s3-add")
		if !id("save-secret").isHittable { app.swipeUp() }
		id("save-secret").tap()
		see("5678")
		let secrets = try read("state")["secrets"] as? [[String: Any]] ?? []
		XCTAssertTrue(secrets.contains { $0["name"] as? String == "RESEND_API_KEY" && $0["kind"] as? String == "runtime" })
		XCTAssertFalse(element("re_12345678").exists, "the value is on screen")
		element("STRIPE_SECRET_KEY").tap()
		app.buttons["Remove"].firstMatch.tap()
		app.alerts.buttons["Remove"].tap()
		XCTAssertTrue(element("STRIPE_SECRET_KEY").waitForNonExistence(timeout: 10))
		app.navigationBars.buttons.firstMatch.tap()
		element("Internet access").tap()
		see("Allowlist only")
		keep("setup-s4-network")
		app.navigationBars.buttons.firstMatch.tap()
		element("Machine setup").tap()
		see("Environment ready")
		keep("setup-s5-machine")
	}

	/// A thread's files on a machine that was asleep, and its changes.
	func test12Files() throws {
		arrive()
		_ = try read("reset?machine=asleep")
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("chat-menu").waitForExistence(timeout: 10))
		id("chat-menu").tap()
		app.buttons["Files"].firstMatch.tap()
		XCTAssertTrue(id("find-file").waitForExistence(timeout: 10))
		app.buttons["src"].firstMatch.tap()
		XCTAssertTrue(app.buttons["src/server/routes"].waitForExistence(timeout: 5))
		keep("setup-f1-files")
		app.buttons["src/server/routes"].firstMatch.tap()
		app.buttons["src/server/routes/orders.ts"].firstMatch.tap()
		see("listOrders", 15)
		keep("setup-f2-file")
		app.buttons["File actions"].firstMatch.tap()
		app.buttons["Mention in the thread"].firstMatch.tap()
		XCTAssertTrue(id("composer-input").waitForExistence(timeout: 5))
		usleep(700_000)
		XCTAssertTrue((id("composer-input").value as? String ?? "").contains("orders.ts"))
		keep("setup-f3-mention")
		_ = try read("reset?machine=asleep")
		id("chat-menu").tap()
		app.buttons["Changes"].firstMatch.tap()
		see("Starting the machine")
		see("checkout.test.ts", 15)
	}

	/// A message the server refuses inside its answer: said, kept, and nothing lost.
	func test13RefusedMessage() throws {
		arrive()
		element("Upgrade dependencies").tap()
		XCTAssertTrue(id("composer-input").waitForExistence(timeout: 10))
		id("composer-input").tap()
		id("composer-input").typeText("please refuse this")
		send()
		see("A turn is already running.")
		XCTAssertEqual(id("composer-input").value as? String, "please refuse this")
		see("Upgrade all dependencies.")
		keep("setup-r1-refused")
		// The run that failed goes on with one tap.
		id("continue-failed").tap()
		see("Continue")
		XCTAssertFalse(app.staticTexts["A turn is already running."].exists)
	}

	/// Archived and brought back; a plan disconnected; a waiting message edited.
	func test14TakeBack() throws {
		arrive()
		element("Upgrade dependencies").tap()
		XCTAssertTrue(id("chat-menu").waitForExistence(timeout: 10))
		id("chat-menu").tap()
		app.buttons["Archive"].firstMatch.tap()
		see("What should we build?")
		openSidebar()
		id("open-settings").tap()
		app.buttons["Archived"].firstMatch.tap()
		see("Upgrade dependencies")
		sleep(1)
		keep("setup-b1-archived")
		app.buttons["Restore"].firstMatch.tap()
		see("Nothing archived")
		app.navigationBars.buttons.firstMatch.tap()
		XCTAssertTrue(id("open-settings").waitForExistence(timeout: 5))
		see("Upgrade dependencies")
		id("open-settings").tap()
		app.buttons["AI plans"].firstMatch.tap()
		XCTAssertTrue(app.buttons["ChatGPT plan actions"].firstMatch.waitForExistence(timeout: 10))
		sleep(1)  // The sheet is still sliding in: a tap would miss.
		app.buttons["ChatGPT plan actions"].firstMatch.tap()
		keep("setup-b2-plans")
		app.buttons["Disconnect"].firstMatch.tap()
		XCTAssertTrue(app.alerts.firstMatch.waitForExistence(timeout: 5))
		app.alerts.buttons["Disconnect"].tap()
		XCTAssertTrue(id("connect-codex").waitForExistence(timeout: 5))
	}

	func test15EditAWaitingMessage() throws {
		arrive()
		element("Add dark mode toggle").tap()
		XCTAssertTrue(id("composer-input").waitForExistence(timeout: 10))
		id("composer-input").tap()
		id("composer-input").typeText("and in blue")
		send()
		see("Queued")
		keep("setup-b3-queued")
		id("waiting-actions").tap()
		app.buttons["Edit"].firstMatch.tap()
		usleep(900_000)
		XCTAssertEqual(id("composer-input").value as? String, "and in blue")
		XCTAssertFalse(app.staticTexts["Queued"].exists)
		send()
		XCTAssertTrue(id("send-queued-now").waitForExistence(timeout: 5))
		id("send-queued-now").tap()
		see("Sending now")
		keep("setup-b4-sending-now")
		XCTAssertTrue(app.staticTexts["Sending now"].waitForNonExistence(timeout: 10))
		see("and in blue")
		// Several wait; the newest stays in view.
		for text in ["then the tests", "use the new colours", "check it on a phone", "open the pull request", "and the docs"] {
			compose(text)
			send()
			see("Queued: " + text)
		}
		see("5 waiting")
		XCTAssertTrue(element("Queued: and the docs").isHittable)
		keep("setup-b5-stacked")
	}

	func test16ThreadsOnTheComputer() throws {
		app.terminate()
		_ = try read("reset?computer=ask")
		XCUIDevice.shared.system.open(URL(string: "exp://127.0.0.1:8091")!)
		arrive()
		see("Allow it there if asked", 25)
		keep("setup-c1-asks")
		_ = try read("computer?allow=yes")
		see("Speed up the shop page", 25)
		keep("setup-c2-listed")
		element("Speed up the shop page").tap()
		see("It loads every product image at once")
		sleep(1)
		keep("setup-c3-thread")
		id("chat-menu").tap()
		see("Open these in ytimesy on MacBook")
		XCTAssertFalse(app.buttons["Terminal"].firstMatch.isEnabled, "the terminal is on the computer")
		keep("setup-c3b-menu")
		// An iPad's menu has no Cancel: a tap beside it closes it.
		if UIDevice.current.userInterfaceIdiom == .pad {
			app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
		} else {
			app.buttons["Cancel"].firstMatch.tap()
		}
		compose("and the cart")
		send()
		see("I ran the checks and they pass.", 20)
		keep("setup-c4-replied")
		id("model-button").tap()
		XCTAssertTrue(id("models-sheet").waitForExistence(timeout: 5))
		sleep(1)
		keep("setup-c5-models")
		XCTAssertFalse(id("connect-plan").exists)
		app.swipeDown(velocity: .fast)
		_ = try read("computer?mode=off")
		see("Reconnecting", 25)
		openSidebar()
		see("Off, or ytimesy is not open there", 30)
		keep("setup-c6-off")
	}

	/// The sidebar follows a swipe from anywhere, but not one over wide code.
	func test17SwipeForTheSidebar() throws {
		try XCTSkipIf(UIDevice.current.userInterfaceIdiom == .pad, "there the sidebar does not slide")
		arrive()
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("chat-menu").waitForExistence(timeout: 10))
		usleep(900_000)
		func swipe(from start: CGFloat, to end: CGFloat, y: CGFloat) {
			let line = { (x: CGFloat) in
				self.app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: self.app.frame.width * x, dy: y))
			}
			line(start).press(forDuration: 0.02, thenDragTo: line(end))
			usleep(900_000)
		}
		let code = element("expect(cart.lines")
		XCTAssertTrue(code.waitForExistence(timeout: 10))
		let y = code.frame.midY
		let before = code.frame.minX
		swipe(from: 0.7, to: 0.3, y: y)
		XCTAssertLessThan(code.frame.minX, before - 20, "the code did not scroll")
		swipe(from: 0.3, to: 0.6, y: y)
		XCTAssertFalse(id("open-settings").isHittable, "scrolling code back opened the sidebar")
		// A short flick from the middle: a third of the drawer, let go while moving.
		let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.45, dy: 0.25))
		from.press(forDuration: 0.02, thenDragTo: from.withOffset(CGVector(dx: 125, dy: 0)), withVelocity: 900, thenHoldForDuration: 0)
		usleep(900_000)
		XCTAssertTrue(id("open-settings").isHittable, "a flick from the middle did not open the sidebar")
		keep("setup-w1-swiped")
		swipe(from: 0.7, to: 0.1, y: app.frame.height * 0.5)
		XCTAssertFalse(id("open-settings").isHittable, "a swipe back did not close it")
	}

	/// On an iPad: the list stays beside the thread, and turning it loses nothing.
	func test18WideScreen() throws {
		try XCTSkipIf(UIDevice.current.userInterfaceIdiom != .pad, "an iPad's layout")
		XCUIDevice.shared.orientation = .portrait
		arrive()
		XCTAssertFalse(id("open-sidebar").exists, "a button for a sidebar that is already there")
		keep("wide-1-new")
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("transcript").waitForExistence(timeout: 10))
		XCTAssertTrue(id("open-settings").isHittable, "opening a thread hid the list")
		let field = id("composer-input")
		XCTAssertLessThanOrEqual(field.frame.width, 760, "the composer is stretched")
		XCTAssertGreaterThan(field.frame.minX, id("side").frame.maxX, "the composer is under the list")
		compose("half a thought")
		keep("wide-2-typing")
		// Beside whatever draft an earlier run left in this thread.
		let typed = field.value as? String ?? ""
		XCTAssertTrue(typed.contains("half a thought"), typed)
		XCUIDevice.shared.orientation = .landscapeLeft
		usleep(1_500_000)
		XCTAssertEqual(field.value as? String, typed, "turning it lost the draft")
		keep("wide-3-turned")
		hideKeyboard()
		id("open-settings").tap()
		see("test@example.test")
		keep("wide-4-settings")
		XCUIDevice.shared.orientation = .portrait
	}

	/// Every other screen, kept to look at.
	func test11Tour() throws {
		app.terminate()
		_ = try read("reset")
		XCUIDevice.shared.system.open(URL(string: "exp://127.0.0.1:8091")!)
		arrive()
		keep("setup-z1-sidebar")
		id("open-settings").tap()
		XCTAssertTrue(id("sign-out").waitForExistence(timeout: 10))
		keep("setup-z2-settings")
		app.swipeDown(velocity: .fast)
		id("open-pulls").tap()
		XCTAssertTrue(id("pull-128").waitForExistence(timeout: 10))
		keep("setup-z3-pulls")
		id("pull-128").tap()
		see("Unit tests")
		keep("setup-z4-pull")
		app.navigationBars.buttons.firstMatch.tap()
		app.navigationBars.buttons.firstMatch.tap()
		element("Fix flaky checkout test").tap()
		XCTAssertTrue(id("chat-menu").waitForExistence(timeout: 10))
		keep("setup-z5-chat")
		id("chat-menu").tap()
		keep("setup-z6-menu")
		app.buttons["Changes"].firstMatch.tap()
		keep("setup-z7-changes")
	}

	private func projects() throws -> [String] {
		try read("state")["projects"] as? [String] ?? []
	}

	private func ran() throws -> [String] {
		(try read("state")["terminal"] as? [String: Any])?["ran"] as? [String] ?? []
	}
}
