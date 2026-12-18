import AppKit
import ApplicationServices
import Foundation
import FreefallCore

/// Password fields to black out of frames before they are encoded: their
/// bounds only, never their values.
///
/// - **The focused field fails closed.** Every frame asks Accessibility for
///   the focused element: system-wide on the whole screen (so a password
///   prompt in another process's panel counts), the shared app's in Private
///   mode. When that element is a password field the frame is masked there.
///   When it cannot tell (an AX error other than "no value", a timeout, an
///   unreadable role, bounds that are missing, empty or not finite) or
///   Accessibility is off, the frame is held: not sent at all.
/// - **Other password fields are best effort.** A scan of the front app's
///   (or the shared app's) windows, bounded by node count, a per-element
///   messaging timeout and a deadline, refreshes in the background at most
///   every `ttl` seconds; frames use the last scan of the same app.
///
/// Limits: apps that do not report their fields to Accessibility, custom
/// controls, a field past the scan's budget or moved since the last scan.
/// Electron apps are asked to expose their tree (AXManualAccessibility)
/// while capture runs, and set back afterwards. Chrome's focused field is
/// reported as the page (AXWebArea), so a Chrome password field relies on
/// the scan, which walks web content first.
public final class SecureFieldMask: @unchecked Sendable {
    public static let shared = SecureFieldMask()

    /// What to do with one frame.
    public enum Verdict: Equatable, Sendable {
        case mask([CGRect])  // black these out (Quartz global points), then send
        case hold(Hold)  // send nothing
    }

    public enum Hold: String, Equatable, Sendable {
        case focusedUnknown = "frame held: the focused element may be a password field and could not be checked"
        case noBounds = "frame held: focused password field has no bounds"
        case noAccess = "frame held: Accessibility is off, so password fields cannot be hidden"
    }

    /// Where the frame comes from.
    public enum Scope: Equatable, Sendable {
        case screen(front: pid_t?)  // the whole display; `front` is the app the scan covers
        case app(pid_t)  // Private mode: the shared app only
    }

    var trusted: () -> Bool = { AXIsProcessTrusted() }
    var focused: (Scope) -> FocusedField = { SecureFieldMask.probeFocused($0) }
    var scan: (pid_t) -> Scan = { SecureFieldMask.scanSecure(pid: $0) }
    /// Local log lines (the client log, never the brain).
    public var onLog: ((String) -> Void)?
    private var cappedLogged = Set<pid_t>()
    var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    var background: (@escaping () -> Void) -> Void = { DispatchQueue.global(qos: .utility).async(execute: $0) }
    let ttl = 0.5

    private let lock = NSLock()
    private var last: (pid: pid_t, at: Double, rects: [CGRect])?
    private var scanning = false
    private var trust: (at: Double, ok: Bool)?

    public func verdict(_ scope: Scope) -> Verdict {
        guard isTrusted() else { return .hold(.noAccess) }
        var out: [CGRect]
        switch focused(scope) {
        case .none: out = []
        case .secure(let f): out = [f]
        case .noBounds: return .hold(.noBounds)
        case .unknown: return .hold(.focusedUnknown)
        case .noAccess: return .hold(.noAccess)
        }
        let pid: pid_t?
        switch scope {
        case .screen(let front): pid = front
        case .app(let p): pid = p
        }
        guard let pid else { return .mask(out) }
        lock.lock()
        let known = last?.pid == pid ? last?.rects ?? [] : []
        let due = !scanning && (last?.pid != pid || now() - (last?.at ?? 0) >= ttl)
        if due { scanning = true }
        lock.unlock()
        if due {
            background { [self] in
                let found = scan(pid)
                lock.lock()
                last = (pid, now(), found.rects)
                scanning = false
                let first = found.capped && cappedLogged.insert(pid).inserted
                lock.unlock()
                if first {
                    onLog?("password scan of pid \(pid) stopped at its limit (1500 elements or 0.3 s): "
                        + "password fields past it are not hidden")
                }
            }
        }
        out += known
        return .mask(out)
    }

    private func isTrusted() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        let t = now()
        if let trust, t - trust.at < 1 { return trust.ok }
        let ok = trusted()
        trust = (t, ok)
        return ok
    }

    // MARK: - The focused element

    /// What the focused element is, for masking.
    public enum FocusedField: Equatable, Sendable {
        case none  // nothing focused, or not a password field
        case secure(CGRect)
        case noBounds  // a password field whose bounds are missing, empty or not finite
        case unknown  // an AX error, a timeout or an unreadable role: cannot tell
        case noAccess  // kAXErrorAPIDisabled: no Accessibility permission
    }

    /// One attribute read. `absent` is only kAXErrorNoValue or
    /// kAXErrorAttributeUnsupported; every other error is `failed`.
    public enum AXRead<T> {
        case value(T)
        case absent
        case failed(AXError)

        init(_ err: AXError, _ value: T?) {
            switch err {
            case .success: self = value.map { .value($0) } ?? .failed(.failure)
            case .noValue, .attributeUnsupported: self = .absent
            default: self = .failed(err)
            }
        }
    }

    /// The decision from the answers, kept pure so every error class is tested.
    public static func classify<E>(focus: AXRead<E>, role: (E) -> AXRead<String>, subrole: (E) -> AXRead<String>,
                                   frame: (E) -> AXRead<CGRect>) -> FocusedField {
        func failed(_ e: AXError) -> FocusedField { e == .apiDisabled ? .noAccess : .unknown }
        let element: E
        switch focus {
        case .value(let e): element = e
        case .absent: return .none
        case .failed(let e): return failed(e)
        }
        var names = [String]()
        for read in [role(element), subrole(element)] {
            switch read {
            case .value(let s): names.append(s)
            case .absent: names.append("")
            case .failed(let e): return failed(e)
            }
        }
        guard ElementContext.isSecure(role: names[0], subrole: names[1]) else { return .none }
        switch frame(element) {
        case .value(let f):
            let parts = [f.origin.x, f.origin.y, f.size.width, f.size.height]
            guard parts.allSatisfy(\.isFinite), f.size.width > 0, f.size.height > 0 else { return .noBounds }
            return .secure(f)
        case .absent: return .noBounds
        case .failed(let e): return e == .apiDisabled ? .noAccess : .noBounds
        }
    }

    /// AX messaging timeout for every element these checks touch, so a hung
    /// app cannot stall capture. Never set on the system-wide element: that
    /// would change it for every AX call in the app.
    static let messagingTimeout: Float = 0.08
    /// The longest a frame waits for the focused-element answer.
    static let focusWait = 0.1
    private static let prober = Prober()

    /// The live probe: system-wide focus on the whole screen, the shared
    /// app's focus in Private mode, at most `focusWait` seconds.
    static func probeFocused(_ scope: Scope) -> FocusedField {
        prober.run(limit: focusWait) {
            let focus: AXRead<AXUIElement>
            switch scope {
            case .screen(let front):
                if let front { enableWebAccessibilityIfNeeded(pid: front) }
                focus = element(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute)
            case .app(let pid):
                enableWebAccessibilityIfNeeded(pid: pid)
                let app = AXUIElementCreateApplication(pid)
                AXUIElementSetMessagingTimeout(app, messagingTimeout)
                focus = element(app, kAXFocusedUIElementAttribute)
            }
            if case .value(let e) = focus { AXUIElementSetMessagingTimeout(e, messagingTimeout) }
            return classify(focus: focus, role: { string($0, kAXRoleAttribute) }, subrole: { string($0, kAXSubroleAttribute) },
                            frame: { frame($0) })
        }
    }

    static func element(_ el: AXUIElement, _ name: String) -> AXRead<AXUIElement> {
        var v: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, name as CFString, &v)
        guard err == .success, let v else { return AXRead(err, nil) }
        guard CFGetTypeID(v) == AXUIElementGetTypeID() else { return .failed(.illegalArgument) }
        return .value(v as! AXUIElement)
    }

    static func string(_ el: AXUIElement, _ name: String) -> AXRead<String> {
        var v: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, name as CFString, &v)
        guard err == .success else { return AXRead(err, nil) }
        guard let s = v as? String else { return .failed(.illegalArgument) }  // an unreadable role
        return .value(s)
    }

    static func frame(_ el: AXUIElement) -> AXRead<CGRect> {
        var p: CFTypeRef?, s: CFTypeRef?
        let pe = AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &p)
        guard pe == .success else { return AXRead(pe, nil) }
        let se = AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &s)
        guard se == .success else { return AXRead(se, nil) }
        guard let p, let s, CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else {
            return .failed(.illegalArgument)
        }
        var point = CGPoint.zero, size = CGSize.zero
        guard AXValueGetValue(p as! AXValue, .cgPoint, &point), AXValueGetValue(s as! AXValue, .cgSize, &size) else {
            return .failed(.illegalArgument)
        }
        return .value(CGRect(origin: point, size: size))
    }

    // MARK: - The scan (best effort)

    /// Secure fields in `pid`'s windows: bounds only, never values. Every
    /// element gets the messaging timeout, and the walk stops at `maxNodes`
    /// or after `deadline` seconds, so a hung app cannot stall later scans.
    public struct Scan: Equatable, Sendable {
        public var rects: [CGRect]
        public var capped = false  // stopped at maxNodes or the deadline: fields past it are not found
    }

    static func scanSecure(pid: pid_t, maxNodes: Int = 1500, deadline: Double = 0.3) -> Scan {
        enableWebAccessibilityIfNeeded(pid: pid)
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, messagingTimeout)
        let end = ProcessInfo.processInfo.systemUptime + deadline
        func late() -> Bool { ProcessInfo.processInfo.systemUptime >= end }
        func text(_ r: AXRead<String>) -> String { if case .value(let s) = r { return s }; return "" }
        var out = Scan(rects: [])
        // (element, role): the role is read when an element is pushed, so web
        // areas can go on top and be walked before their siblings.
        func tagged(_ els: [AXUIElement]) -> [(AXUIElement, String)] {
            var tagged: [(AXUIElement, String)] = []
            for el in els {
                if late() { out.capped = true; break }
                AXUIElementSetMessagingTimeout(el, messagingTimeout)
                tagged.append((el, text(string(el, kAXRoleAttribute))))
            }
            return tagged.filter { $0.1 != "AXWebArea" } + tagged.filter { $0.1 == "AXWebArea" }
        }
        var stack = tagged(elements(app, kAXWindowsAttribute))
        var seen = 0
        while let (el, role) = stack.popLast() {
            guard seen < maxNodes, !late() else { out.capped = true; break }
            seen += 1
            if ElementContext.isSecure(role: role, subrole: text(string(el, kAXSubroleAttribute))) {
                if case .value(let f) = frame(el), [f.origin.x, f.origin.y, f.size.width, f.size.height].allSatisfy(\.isFinite),
                   f.size.width > 0, f.size.height > 0 { out.rects.append(f) }
                continue  // nothing under a password field is read
            }
            stack += tagged(elements(el, kAXChildrenAttribute))
        }
        return out
    }

    static func elements(_ el: AXUIElement, _ name: String) -> [AXUIElement] {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let arr = v as? [AXUIElement] else { return [] }
        return arr
    }

    // MARK: - Electron

    private static let electronLock = NSLock()
    /// By process instance, not pid: a process that reuses a pid is asked again.
    nonisolated(unsafe) private static var electronAsked = Set<ProcessIdentity>()
    /// The Electron processes this app turned AXManualAccessibility on for
    /// (it was off): set back to off when capture stops and when the app quits.
    nonisolated(unsafe) private(set) static var electronFlipped: [ProcessIdentity] = []

    private static let webAccessibilityFrameworks = [
        "Contents/Frameworks/Electron Framework.framework",
        "Contents/Frameworks/Google Chrome Framework.framework",
        "Contents/Frameworks/Chromium Framework.framework",
        "Contents/Frameworks/Microsoft Edge Framework.framework",
        "Contents/Frameworks/Brave Browser Framework.framework",
        "Contents/Frameworks/Arc Framework.framework",
    ]

    private static let webAccessibilityBundlePrefixes = [
        "com.google.Chrome",
        "org.chromium.Chromium",
        "com.microsoft.edgemac",
        "com.brave.Browser",
        "company.thebrowser.Browser",
    ]

    /// Electron and Chromium-based browsers build their web accessibility tree
    /// only when asked, through AXManualAccessibility. That costs some memory
    /// and CPU while on, so the value is read first, set only when off, and
    /// restored afterwards (`restoreElectronAccessibility`). Once per process.
    /// (Chrome's AXEnhancedUserInterface is NEVER set: it changes window behaviour.)
    public static func enableWebAccessibilityIfNeeded(pid: pid_t) {
        electronLock.lock()
        defer { electronLock.unlock() }
        guard let id = ProcessIdentity.of(pid), electronAsked.insert(id).inserted,
              let running = NSRunningApplication(processIdentifier: pid),
              let bundle = running.bundleURL else { return }
        let bundleId = running.bundleIdentifier ?? ""
        let matchesFramework = webAccessibilityFrameworks.contains {
            FileManager.default.fileExists(atPath: bundle.appendingPathComponent($0).path)
        }
        let matchesBundleId = webAccessibilityBundlePrefixes.contains { bundleId.hasPrefix($0) }
        guard matchesFramework || matchesBundleId else { return }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, messagingTimeout)
        var current: CFTypeRef?
        if AXUIElementCopyAttributeValue(app, manualAccessibility, &current) == .success, (current as? Bool) == true {
            return  // already on (another assistive app, or the user): not ours to turn off
        }
        guard AXUIElementSetAttributeValue(app, manualAccessibility, kCFBooleanTrue) == .success else { return }
        electronFlipped.append(id)
    }

    static func enableElectronAccessibility(pid: pid_t) {
        enableWebAccessibilityIfNeeded(pid: pid)
    }

    /// Turn AXManualAccessibility back off in every process this app turned
    /// it on for, and forget them. Called when the session closes and when
    /// the app quits, never on a capture restart inside a session (a restart
    /// would race the next capture's check). Synchronous and under the lock,
    /// so no check interleaves. A process that restarted under the same pid
    /// is left alone. A crash or SIGKILL of Freefall leaves the flag on until
    /// that app quits.
    public static func restoreElectronAccessibility() {
        electronLock.lock()
        defer { electronLock.unlock() }
        for id in electronFlipped where ProcessIdentity.stillBound(id, current: ProcessIdentity.of(id.pid)) {
            let app = AXUIElementCreateApplication(id.pid)
            AXUIElementSetMessagingTimeout(app, messagingTimeout)
            AXUIElementSetAttributeValue(app, manualAccessibility, kCFBooleanFalse)
        }
        electronFlipped.removeAll()
        electronAsked.removeAll()
    }

    static let manualAccessibility = "AXManualAccessibility" as CFString
}

/// Runs one focused-element probe at a time on its own queue and waits at
/// most `limit` seconds. A probe still running (a hung app) means the next
/// frames get `unknown` until it returns, so they are held, never sent blind.
final class Prober: @unchecked Sendable {
    private let queue = DispatchQueue(label: "freefall.secure-focus")
    private let lock = NSLock()
    private var busy = false

    final class Box: @unchecked Sendable { var value = SecureFieldMask.FocusedField.unknown }

    func run(limit: Double, _ work: @escaping () -> SecureFieldMask.FocusedField) -> SecureFieldMask.FocusedField {
        lock.lock()
        if busy {
            lock.unlock()
            return .unknown
        }
        busy = true
        lock.unlock()
        let done = DispatchSemaphore(value: 0)
        let box = Box()
        queue.async { [self] in
            let r = work()
            lock.lock()
            box.value = r
            busy = false
            lock.unlock()
            done.signal()
        }
        guard done.wait(timeout: .now() + limit) == .success else { return .unknown }
        lock.lock()
        defer { lock.unlock() }
        return box.value
    }
}
