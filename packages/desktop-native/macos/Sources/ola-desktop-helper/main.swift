import AppKit
import FreefallClient
import FreefallCore

// ola-desktop-helper: headless macOS desktop automation helper embedded inside Ola.
//
//   ola-desktop-helper connect --brain ws://127.0.0.1:<port>/v1/session [--mode background|dry-run|drive|guide]
//       [--target-app NAME] [--capture screen|app] [--confirmations on|off] [--fps 4]
//       [--overlay] [--ink-only] [--drive-consent] [--no-capture] [--once SECONDS]
//   ola-desktop-helper doctor [--json]
//   ola-desktop-helper act [--mode ...] [--target-app NAME] LINE...
//   ola-desktop-helper ax --app NAME [--depth N]
//   ola-desktop-helper elements --app NAME [--mode ...] [LINE...]
//   ola-desktop-helper locate --app NAME --id IDENT [--in-app-frame] [--rect]
//   ola-desktop-helper read --app NAME --id IDENT

struct Args {
    var positional: [String] = []
    var options: [String: String] = [:]
    var flags: Set<String> = []

    init(_ argv: [String]) {
        var i = 0
        let flagNames: Set<String> = [
            "overlay", "ink-only", "drive-consent", "json", "no-capture", "help",
            "no-ax", "sheet", "in-app-frame", "full-display", "live", "speak", "rect"
        ]
        while i < argv.count {
            let a = argv[i]
            if a.hasPrefix("--") {
                let key = String(a.dropFirst(2))
                if let eq = key.firstIndex(of: "=") {
                    options[String(key[..<eq])] = String(key[key.index(after: eq)...])
                } else if flagNames.contains(key) {
                    flags.insert(key)
                } else if i + 1 < argv.count {
                    options[key] = argv[i + 1]
                    i += 1
                } else {
                    flags.insert(key)
                }
            } else {
                positional.append(a)
            }
            i += 1
        }
    }

    func mode(default d: InputMode = .dryRun) -> InputMode {
        guard let m = options["mode"] else { return d }
        guard let mode = InputMode(rawValue: m) else { fail("unknown mode '\(m)' (dry-run|background|drive|guide)") }
        return mode
    }

    var app: String? { options["app"] ?? options["target-app"] }
}

let usage = """
usage: ola-desktop-helper <command> [options]
  connect   stream to Ola DesktopEngineService over loopback WebSocket
  doctor    check macOS permissions and displays (--json for machine output)
  act       run command lines locally
  ax        print an app's accessibility tree
  elements  print the element table; act on it by id
  locate    print an element's center in frame pixels
  read      print an element's value
"""

var argv = Array(CommandLine.arguments.dropFirst())
guard let sub = argv.first else {
    print(usage)
    exit(2)
}
argv.removeFirst()
let args = Args(argv)

switch sub {
case "ax":
    guard let app = args.app else { fail("ax needs --app") }
    Probe.dump(app: app, depth: Int(args.options["depth"] ?? "12") ?? 12)
case "locate":
    guard let app = args.app, let id = args.options["id"] else { fail("locate needs --app and --id") }
    let appFrame = args.flags.contains("in-app-frame")
    if args.flags.contains("rect") {
        let r = Probe.locateRect(app: app, id: id, appFrame: appFrame)
        print("\(r.x) \(r.y) \(r.w) \(r.h)")
    } else {
        let r = Probe.locate(app: app, id: id, appFrame: appFrame)
        print("\(r.x) \(r.y)")
    }
case "read":
    guard let app = args.app, let id = args.options["id"] else { fail("read needs --app and --id") }
    print(Probe.read(app: app, id: id))
case "act":
    if args.positional.isEmpty { fail("act needs at least one command line") }
    let mode = args.mode()
    if mode == .drive { fail("act refuses drive mode; use connect with explicit consent") }
    Probe.act(lines: args.positional, mode: mode, app: args.app, preferAX: !args.flags.contains("no-ax"))
case "hit":
    guard let app = args.app, args.positional.count == 2, let x = Double(args.positional[0]), let y = Double(args.positional[1]) else {
        fail("hit needs --app NAME X Y")
    }
    let root = AXNode.application(pid: Probe.app(app).processIdentifier)
    let g = Displays.mapping(for: Displays.main).toGlobal(x, y)
    let p = CGPoint(x: g.x, y: g.y)
    print("global \(Probe.fmt(p))")
    print("hit test: \(root.element(at: p)?.description ?? "nil")")
    if let n = root.elementOrDeepest(at: p) {
        print("refined:  \(n.description) actions=\(n.actions) focusSettable=\(n.isSettable(kAXFocusedAttribute))")
    }
case "elements":
    guard let app = args.app else { fail("elements needs --app") }
    let mode = args.mode()
    if mode == .drive { fail("elements refuses drive mode") }
    Probe.elements(app: app, lines: args.positional, mode: mode)
case "doctor":
    Doctor.run(json: args.flags.contains("json"))
case "connect":
    Connect.run(args)
case "-h", "--help", "help":
    print(usage)
default:
    print(usage)
    exit(2)
}
