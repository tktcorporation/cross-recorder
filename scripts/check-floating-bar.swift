import AppKit
import WebKit

func fail(_ message: String) -> Never {
    print("Floating bar check failed: \(message)")
    exit(1)
}

@MainActor
final class Check: NSObject, WKNavigationDelegate {
    let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 176, height: 54),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)

    func start(_ url: URL) {
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hidesOnDeactivate = false
        panel.ignoresMouseEvents = true
        panel.level = .floating
        panel.center()
        let view = WKWebView(frame: panel.contentView!.bounds, configuration: WKWebViewConfiguration())
        view.setValue(false, forKey: "drawsBackground")
        view.navigationDelegate = self
        panel.contentView = view
        panel.orderFrontRegardless()
        view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        Task { @MainActor in
            do {
                let first = try await snapshot(view, "00:05")
                panel.orderOut(nil)
                _ = try await view.evaluateJavaScript("renderSample(6, 0.8); true")
                panel.orderFrontRegardless()
                let second = try await snapshot(view, "00:06")
                guard first != second else { fail("Timer pixels did not update after reopening") }
                print("Floating bar passed before and after reopening")
                exit(0)
            } catch {
                fail(String(describing: error))
            }
        }
    }

    func snapshot(_ view: WKWebView, _ time: String) async throws -> [Bool] {
        let script = """
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            return document.querySelector('[role=timer]').textContent;
            """
        let timer: String? = try await withCheckedThrowingContinuation { continuation in
            view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                continuation.resume(with: result.map { $0 as? String })
            }
        }
        guard timer == time, panel.isVisible, !panel.isKeyWindow else {
            fail("Expected visible, inactive panel at \(time)")
        }

        // Sample WebKit's rendered view, including CSS clipping, without screen capture permission.
        let image = try await view.takeSnapshot(configuration: nil)
        guard let data = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: data) else {
            fail("Missing snapshot at \(time)")
        }
        func pixel(_ x: Int, _ y: Int) -> NSColor {
            let px = x * bitmap.pixelsWide / 176
            let py = y * bitmap.pixelsHigh / 54
            guard let color = bitmap.colorAt(x: px, y: py)?.usingColorSpace(.sRGB) else {
                fail("Unreadable pixel at \(x), \(y)")
            }
            return color
        }
        for (x, y) in [(159, 27), (138, 40), (42, 40)] {
            let color = pixel(x, y)
            guard color.alphaComponent > 0.95, color.brightnessComponent < 0.2 else {
                fail("Clipped capsule at \(time), pixel \(x), \(y) was \(color)")
            }
        }
        for (x, y) in [(1, 1), (174, 1), (1, 52), (174, 52)] {
            let color = pixel(x, y)
            guard color.alphaComponent < 0.1 || color.brightnessComponent > 0.9 else {
                fail("Unexpected background at \(time), pixel \(x), \(y) was \(color)")
            }
        }
        // The waveform ends left of x = 100, so bright pixels from x = 105 belong to the clock.
        var ink = [Bool]()
        for y in 18...35 {
            for x in 105...150 { ink.append(pixel(x, y).blueComponent > 0.6) }
        }
        guard ink.contains(true) else { fail("Missing timer at \(time)") }
        return ink
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let check = Check()
    check.start(URL(fileURLWithPath: CommandLine.arguments[1]))
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { fail("Timed out waiting for WebKit") }
    withExtendedLifetime(check) { app.run() }
}
