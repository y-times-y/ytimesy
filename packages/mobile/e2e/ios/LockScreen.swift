import XCTest

/// The box of every agent on the Lock Screen and in the Dynamic Island, in the
/// real app (Expo Go has none) against the mock server. Run by mobile-ios.yml,
/// which keeps the pictures.
final class LockScreen: XCTestCase {
	private let app = XCUIApplication(bundleIdentifier: "com.ytimesy.app")
	private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
	private let server = "http://127.0.0.1:8797"

	private func picture(_ name: String) {
		let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
		shot.name = name
		shot.lifetime = .keepAlways
		add(shot)
	}

	private func read(_ path: String) throws -> [String: Any] {
		let data = try Data(contentsOf: URL(string: server + path)!)
		return try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
	}

	private func box(_ title: String, _ working: Int, _ needs: Int, _ rows: [[String: Any]]) throws {
		let box: [String: Any] = ["title": title, "working": working, "needs": needs, "more": 0, "rows": rows]
		let text = String(data: try JSONSerialization.data(withJSONObject: box), encoding: .utf8)!
		var url = URLComponents(string: server + "/__test/box")!
		url.queryItems = [URLQueryItem(name: "is", value: text)]
		let told = String(data: try Data(contentsOf: url.url!), encoding: .utf8) ?? ""
		XCTAssertTrue(told.contains("ok"), "the mock server refused the box: \(told)")
	}

	private func id(_ identifier: String) -> XCUIElement {
		app.descendants(matching: .any)[identifier].firstMatch
	}

	private func inSystem(_ label: String) -> XCUIElement {
		springboard.descendants(matching: .any)
			.matching(NSPredicate(format: "label CONTAINS %@", label)).firstMatch
	}

	private func lock() {
		XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
		sleep(2)
		XCUIDevice.shared.press(.home)
		sleep(2)
	}

	/// A tap on a sheet that still slides up lands where the button was.
	private func still(_ element: XCUIElement) {
		var before = CGRect.null
		for _ in 0..<20 where element.frame != before {
			before = element.frame
			sleep(1)
		}
	}

	/// A question of the system's takes no tap while it fades in.
	private func press(_ button: XCUIElement) {
		for _ in 0..<4 where button.exists {
			button.tap()
			if button.waitForNonExistence(timeout: 5) { return }
		}
	}

	func testBox() throws {
		continueAfterFailure = false
		let now = Date().timeIntervalSince1970 * 1000
		let three: [[String: Any]] = [
			["title": "Cancel waiting", "state": "needs you", "color": "#FFD25E"],
			["title": "Retry failed checks", "state": "working", "color": "#A3D14A", "since": now - 124_000],
			["title": "Side chat model", "state": "working", "color": "#F08A9B", "since": now - 191_000],
			["title": "Faster first paint", "state": "working", "color": "#F29A5B", "since": now - 3_700_000],
		]
		_ = try read("/__test/reset")
		app.launch()
		// A Mac that has only just started a simulator is slow at everything.
		let github = id("sign-in-github")
		if github.waitForExistence(timeout: 90) {
			github.tap()
			let go = springboard.buttons["Continue"]
			if go.waitForExistence(timeout: 30) { press(go) }
		}
		XCTAssertTrue(id("open-sidebar").waitForExistence(timeout: 90), "the app did not open")
		picture("opened")
		id("open-sidebar").tap()
		XCTAssertTrue(id("open-settings").waitForExistence(timeout: 10))
		usleep(700_000)
		id("open-settings").tap()
		let turnOn = id("allow-notifications")
		XCTAssertTrue(turnOn.waitForExistence(timeout: 30), "no way to turn notifications on")
		still(turnOn)
		turnOn.tap()
		let allow = springboard.buttons["Allow"]
		XCTAssertTrue(allow.waitForExistence(timeout: 30), "the system did not ask about notifications")
		press(allow)
		XCTAssertTrue(id("notify-working").waitForExistence(timeout: 30), "no switch for the box")
		picture("settings")
		try box("3 working, 1 needs you", 3, 1, three)

		// Coming back to the app starts it.
		XCUIDevice.shared.press(.home)
		sleep(1)
		app.activate()
		sleep(10)
		// The first drawing takes the system minutes on a slow Mac, and longer
		// when it is asked what is on screen meanwhile: it is left alone.
		XCUIDevice.shared.press(.home)
		let patience = ProcessInfo.processInfo.environment["BOX_WAIT"].flatMap(UInt32.init) ?? 5
		sleep(patience)
		let shown = inSystem("3 working, 1 needs you")
		for _ in 0..<3 {
			lock()
			if shown.waitForExistence(timeout: 20) { break }
		}
		picture("lock-first")
		XCTAssertTrue(shown.exists, "no box on the Lock Screen")
		XCTAssertTrue(inSystem("Cancel waiting").exists)
		// The system asks once whether the app may keep showing it.
		let keep = springboard.buttons["Allow"]
		if keep.exists { keep.tap() }
		sleep(1)
		picture("lock")

		XCUIDevice.shared.press(.home)
		sleep(3)
		picture("island")
		let island = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.035))
		island.press(forDuration: 1.2)
		sleep(1)
		picture("island-open")
		XCUIDevice.shared.press(.home)
		lock()

		// A GitHub Mac (the one that is given a wait) gets no address from Apple.
		if ProcessInfo.processInfo.environment["BOX_WAIT"] != nil { return }
		let phone = try read("/__test/state")["phone"] as? [String: Any]
		let token = phone?["liveToken"] as? String
		try (token ?? "none").write(toFile: "/tmp/live-token.txt", atomically: true, encoding: .utf8)
		XCTAssertNotNil(token, "the server was not told where the box is")

		// Someone outside may now change it through Apple (see mobile-ios.yml).
		let pushed = inSystem("Sent through Apple")
		if token != nil, pushed.waitForExistence(timeout: 240) { picture("pushed") }
		try String(pushed.exists).write(toFile: "/tmp/live-pushed.txt", atomically: true, encoding: .utf8)
	}
}
