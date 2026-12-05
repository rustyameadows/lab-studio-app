// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "LabStudio",
    platforms: [.macOS(.v15)],
    products: [.executable(name: "LabStudio", targets: ["LabStudio"])],
    targets: [
        .executableTarget(
            name: "LabStudio",
            path: "macOS/Sources/LabStudio",
            swiftSettings: [.defaultIsolation(MainActor.self)]
        ),
        .testTarget(name: "LabStudioTests", dependencies: ["LabStudio"], path: "macOS/Tests/LabStudioTests")
    ]
)
