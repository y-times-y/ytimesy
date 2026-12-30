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
	private func arrive() {
		let github = id("sign-in-github")
		let menu = id("open-sidebar")
		let end = Date().addingTimeInterval(40)
		while Date() < end, !github.exists, !menu.exists { usleep(300_000) }
		if github.exists {
			github.tap()
			allowBrowser()
		}
		see("What should we build?", 20)
		menu.tap()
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
		field.typeText(text)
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
		id("send-button").tap()
		let reply = element("I ran the checks and they pass.")
		XCTAssertTrue(reply.waitForExistence(timeout: 12))
		usleep(800_000)
		XCTAssertLessThan(reply.frame.maxY, id("composer-input").frame.minY, "the reply is under the composer")
		XCTAssertEqual(try chat("Fix flaky checkout test")?["turnStatus"] as? String, "completed")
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
		app.buttons["Add a project"].firstMatch.tap()
		XCTAssertTrue(id("connect-github").waitForExistence(timeout: 10))
		keep("setup-2-github")
		id("connect-github").tap()
		allowBrowser()
		XCTAssertTrue(id("new-repository").waitForExistence(timeout: 20))
		keep("setup-3-repositories")
		id("new-repository").tap()
		let name = app.textFields["Repository name"]
		XCTAssertTrue(name.waitForExistence(timeout: 5))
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
		app.buttons["Copy code and open ChatGPT"].firstMatch.tap()
		// The page approves the code; the app closes it by itself.
		see("Connected", 20)
		keep("setup-8-connected")
		app.swipeDown(velocity: .fast)
		compose("Build the first page")
		id("send-button").tap()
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

	private func ran() throws -> [String] {
		(try read("state")["terminal"] as? [String: Any])?["ran"] as? [String] ?? []
	}
}
