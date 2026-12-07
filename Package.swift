// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "LabStudio",
    platforms: [.macOS(.v15)],
    products: [.executable(name: "LabStudio", targets: ["LabStudio"])],
    targets: [
        // Use the pinned official SwiftPM artifact directly. The public download needs no account.
        .binaryTarget(
            name: "Sparkle",
            url: "https://github.com/sparkle-project/Sparkle/releases/download/2.10.1/Sparkle-for-Swift-Package-Manager.zip",
            checksum: "4c2e48a3e50ebcc2c88a58a4c7264a1a99c3c31857ce754357afb9cdb323022a"
        ),
        .executableTarget(
            name: "LabStudio",
            dependencies: ["Sparkle"],
            path: "macOS/Sources/LabStudio",
            swiftSettings: [.defaultIsolation(MainActor.self)]
        ),
        .testTarget(name: "LabStudioTests", dependencies: ["LabStudio"], path: "macOS/Tests/LabStudioTests")
    ]
)
