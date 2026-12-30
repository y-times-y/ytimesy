import CoreGraphics
import Foundation
let a = CommandLine.arguments.dropFirst().map { Double($0)! }
func post(_ t: CGEventType, _ x: Double, _ y: Double) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)!.post(tap: .cghidEventTap); usleep(25000) }
post(.mouseMoved, a[0], a[1]); usleep(200000)
post(.leftMouseDown, a[0], a[1]); usleep(150000)
if a.count == 4 {
  for i in 1...40 { let f = Double(i) / 40; post(.leftMouseDragged, a[0] + (a[2] - a[0]) * f, a[1] + (a[3] - a[1]) * f) }
  usleep(500000); post(.leftMouseUp, a[2], a[3])
} else { post(.leftMouseUp, a[0], a[1]) }
