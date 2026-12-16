// swift-tools-version: 6.0
// Ola built-in desktop automation helper (macOS Swift native core, derived from Freefall MIT).
// Builds with Command Line Tools only (no Xcode required):
//   swift build -c release --product ola-desktop-helper
import PackageDescription

let v5: [SwiftSetting] = [.swiftLanguageMode(.v5)]

let package = Package(
    name: "OlaDesktopNative",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "FreefallCore", targets: ["FreefallCore"]),
        .library(name: "FreefallClient", targets: ["FreefallClient"]),
        .executable(name: "ola-desktop-helper", targets: ["ola-desktop-helper"]),
    ],
    targets: [
        .target(name: "FreefallCore", swiftSettings: v5),
        .target(
            name: "FreefallClient",
            dependencies: ["FreefallCore"],
            swiftSettings: v5,
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("AppKit"),
                .linkedFramework("Carbon"),
                .linkedFramework("CoreAudio"),
                .linkedFramework("AudioToolbox"),
                .linkedFramework("ServiceManagement"),
            ]
        ),
        .executableTarget(
            name: "ola-desktop-helper",
            dependencies: ["FreefallCore", "FreefallClient"],
            swiftSettings: v5
        ),
    ]
)
