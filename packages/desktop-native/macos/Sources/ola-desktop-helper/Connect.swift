import AppKit
import AVFoundation
import Foundation
import FreefallClient
import FreefallCore

/// `ola-desktop-helper connect`: headless desktop automation client managed by Ola Main process.
enum Connect {
    static var session: ClientSession?
    static var overlay: OverlayController?
    static var signalSources: [DispatchSourceSignal] = []

    static func run(_ args: Args) {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        var cfg = SessionConfig()
        if let b = args.options["brain"] {
            let s = b.contains("/v1/") ? b : b.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/v1/session"
            guard let u = URL(string: s) else { fail("bad --brain URL") }
            cfg.brainURL = u
        }
        // Read ephemeral owner token from child environment (never written to disk).
        let env = ProcessInfo.processInfo.environment
        if let token = env[BrainLaunch.ownerTokenEnv] ?? env["OLA_DESKTOP_OWNER_TOKEN"], !token.isEmpty {
            cfg.ownerToken = token
        }
        cfg.mode = args.mode(default: .background)
        cfg.driveConsent = args.flags.contains("drive-consent")
        if cfg.mode == .drive && !cfg.driveConsent { fail("drive mode needs --drive-consent (it moves your real pointer)") }
        cfg.targetApp = args.app
        guard let capture = CaptureMode.resolve(args.options["capture"], targetApp: args.app) else {
            fail("unknown capture '\(args.options["capture"] ?? "")' (screen|app)")
        }
        if capture == .app && args.app == nil { fail("--capture app needs --target-app NAME") }
        cfg.captureMode = capture
        if let c = args.options["confirmations"] { cfg.confirmations = (c != "off") }
        cfg.capture.maxFPS = Double(args.options["fps"] ?? "4") ?? 4
        cfg.capture.cropToTarget = !args.flags.contains("full-display")
        cfg.captureEnabled = !args.flags.contains("no-capture")
        if let c = args.options["confirm"] { cfg.autoConfirm = (c == "yes") }
        let inkOnly = args.flags.contains("ink-only")
        let hasOverlay = args.flags.contains("overlay") || inkOnly
        cfg.flyToTargets = args.flags.contains("overlay") && !inkOnly
        if let i = args.options["interrupt-on-input"] { cfg.interruptOnUserInput = (i == "yes") }
        if let t = args.options["pointer-tolerance"] {
            guard let tol = PointerTolerance(rawValue: t) else { fail("--pointer-tolerance takes sensitive, standard or assistive") }
            cfg.pointerTolerance = tol
        }
        cfg.speakLive = args.flags.contains("speak")
        if hasOverlay {
            let o = OverlayController(showBuddy: !inkOnly)
            o.show()
            overlay = o
        }
        let s = ClientSession(config: cfg, overlay: overlay)
        let t0 = Date()
        func log(_ m: String) { print(String(format: "[%6.2f] ", Date().timeIntervalSince(t0)) + m); fflush(stdout) }
        var frames = 0
        s.events.log = log
        s.events.connected = { c in
            log("session.created \(c.session) brain=\(c.brain ?? "?")")
        }
        s.events.axQuery = { _, n, ms in log(String(format: "ax.query -> %d elements in %.0f ms", n, ms)) }
        s.events.disconnected = { why in log("disconnected: \(why)"); exit(why.contains("1000") ? 0 : 3) }
        s.events.error = { e in log("error \(e.code): \(e.message)") }
        s.events.safety = { e, done in if done { log("safety \(e.cmd_id) \(e.outcome ?? "?")\(e.reason.map { ": \($0)" } ?? "")") } }
        s.events.frame = { f in
            frames += 1
            if frames == 1 || frames % 20 == 0 { log("frame seq=\(f.seq) \(f.width)x\(f.height) \(f.jpeg.count / 1024) KB") }
        }
        s.events.commandDone = { c, out in
            let obs = out.observed.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
            log("cmd \(c.cmd_id) \(out.ok ? "ok" : "FAIL") \(c.line)  via=\(out.via)\(out.error.map { " error=\($0)" } ?? "") \(obs)")
        }

        // Graceful shutdown on SIGTERM / SIGINT so held keys/buttons are always released.
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler {
                s.close()
                exit(0)
            }
            src.resume()
            signalSources.append(src)
        }

        session = s
        s.start()
        if let once = args.options["once"].flatMap(Double.init) {
            DispatchQueue.main.asyncAfter(deadline: .now() + once) {
                log("done after \(once) s; frames sent \(s.connection.sentFrames), events sent \(s.connection.sentEvents)")
                s.close()
                exit(0)
            }
        }
        app.run()
    }
}

/// `ola-desktop-helper doctor [--json]`: permissions, displays, keyboard layout. Prompts for nothing.
enum Doctor {
    struct DisplayInfo: Codable {
        let id: UInt32
        let widthPt: Int
        let heightPt: Int
        let scale: Double
        let originX: Int
        let originY: Int
        let frameWidth: Int
        let frameHeight: Int
    }

    struct Report: Codable {
        let screenRecording: Bool
        let accessibility: Bool
        let postEvents: Bool
        let inputMonitoring: Bool
        let displays: [DisplayInfo]
        let keyboardLayout: String
    }

    static func run(json: Bool = false) {
        let screenRecording = CGPreflightScreenCaptureAccess()
        let accessibility = AXPermission.trusted
        let postEvents = CGPreflightPostEventAccess()
        let inputMonitoring = CGPreflightListenEventAccess()
        let displays = Displays.all().map { d -> DisplayInfo in
            let m = Displays.mapping(for: d)
            return DisplayInfo(
                id: d.id,
                widthPt: Int(d.widthPt),
                heightPt: Int(d.heightPt),
                scale: d.scale,
                originX: Int(d.x),
                originY: Int(d.y),
                frameWidth: m.shotW,
                frameHeight: m.shotH
            )
        }
        let layout = KeyboardLayout.shared.currentLayoutID
        if json {
            let report = Report(
                screenRecording: screenRecording,
                accessibility: accessibility,
                postEvents: postEvents,
                inputMonitoring: inputMonitoring,
                displays: displays,
                keyboardLayout: layout
            )
            if let data = try? JSONEncoder().encode(report), let str = String(data: data, encoding: .utf8) {
                print(str)
                return
            }
        }
        func line(_ k: String, _ ok: Bool, _ note: String = "") {
            print("\(ok ? "ok  " : "MISS") \(k)\(note.isEmpty ? "" : "  (\(note))")")
        }
        line("Screen Recording", screenRecording)
        line("Accessibility", accessibility)
        line("Post events", postEvents)
        line("Listen to input", inputMonitoring, "needed to stop when you touch the mouse or keyboard")
        let mic = AVCaptureDevice.authorizationStatus(for: .audio)
        line("Microphone", mic == .authorized, mic == .notDetermined ? "not asked yet" : "")
        for d in displays {
            print("     display \(d.id): \(d.widthPt)x\(d.heightPt) pt @\(d.scale)x origin \(d.originX),\(d.originY) -> frames \(d.frameWidth)x\(d.frameHeight)")
        }
        print("     keyboard layout: \(layout)  'a' -> key \(KeyboardLayout.shared.keyCode(for: "a").map(String.init) ?? "?")")
    }
}
