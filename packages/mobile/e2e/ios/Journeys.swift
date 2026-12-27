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
			let go = springboard.buttons["Continue"]
			XCTAssertTrue(go.waitForExistence(timeout: 10), "the system asks before the browser sheet")
			go.tap()
		}
		see("What should we build?", 20)
		menu.tap()
		XCTAssertTrue(id("open-settings").waitForExistence(timeout: 10))
		usleep(700_000)
		XCTAssertTrue(id("open-settings").isHittable, "the sidebar did not open")
	}

	private func compose(_ text: String) {
		let field = id("composer-input")
		XCTAssertTrue(field.waitForExistence(timeout: 10))
		field.tap()
		// A tap while the sidebar still slides away goes to the sidebar.
		if !app.keyboards.firstMatch.waitForExistence(timeout: 3) { field.tap() }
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

	/// The system asks after the first message; then a switch reaches the server.
	func test2bNotifications() throws {
		arrive()
		element("Fix flaky checkout test").tap()
		compose("run it again")
		id("send-button").tap()
		let allow = springboard.buttons["Allow"]
		if allow.waitForExistence(timeout: 6) { allow.tap() }
		let end = Date().addingTimeInterval(10)
		while Date() < end, !(try read("state")["phone"] is [String: Any]) { usleep(200_000) }
		XCTAssertNotNil(try read("state")["phone"] as? [String: Any], "the phone did not register")
		id("open-sidebar").tap()
		XCTAssertTrue(id("open-settings").waitForExistence(timeout: 10))
		usleep(700_000)
		id("open-settings").tap()
		see("A thread needs you")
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
}
