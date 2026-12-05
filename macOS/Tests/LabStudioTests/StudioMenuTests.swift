import Foundation
import Synchronization
import Testing
@testable import LabStudio

@MainActor
@Test func menuLabelsMatchLinuxPanel() {
    let name = "Color bench"
    let states = [
        "IDLE": "Idle", "RUNNING": "Printing 42%", "PAUSE": "Paused 42%", "PAUSED": "Paused 42%",
        "FINISH": "Finished", "FAILED": "Failed", "PREPARE": "Preparing", "SLICING": "Slicing",
        "INIT": "Initializing", "WARMING_UP": "WARMING_UP"
    ]
    for (state, title) in states {
        let status: StudioFields = [
            "connection": .string("live"),
            "report": .object(["state": .string(state), "progress": .int(42)])
        ]
        #expect(StudioMenuRow.printerLabel(name, status: status) == "\(name)  ·  \(title)")
    }
    #expect(StudioMenuRow.printerLabel(name, status: [
        "connection": .string("demo"),
        "report": .object(["state": .string("RUNNING"), "progress": .double(62.5)])
    ]) == "Color bench  ·  Demo · Printing 62.5%")
    #expect(StudioMenuRow.printerLabel(name, status: ["connection": .string("live")]) == "Color bench  ·  Connected")
    let connectionLabels = [
        "unpaired": "Not paired", "connecting": "Connecting…", "offline": "Offline",
        "stale": "Status is stale", "unknown": "Status unavailable"
    ]
    for (connection, title) in connectionLabels {
        #expect(StudioMenuRow.printerLabel(name, status: ["connection": .string(connection)]) == "\(name)  ·  \(title)")
    }
}

@MainActor
@Test func menuDefaultsOnAndPreservesAnExplicitPreference() throws {
    let suite = "StudioMenuTests-\(UUID())"
    let preferences = try #require(UserDefaults(suiteName: suite))
    defer { preferences.removePersistentDomain(forName: suite) }
    #expect(StudioMenuPreference.isEnabled(in: preferences))
    preferences.set(false, forKey: StudioMenuPreference.key)
    #expect(!StudioMenuPreference.isEnabled(in: preferences))
    preferences.set(true, forKey: StudioMenuPreference.key)
    #expect(StudioMenuPreference.isEnabled(in: preferences))
}

@MainActor
@Test func emptyMenuOpensDevicesAndEachPrinterHasItsOwnRoute() {
    #expect(StudioMenuRow.reading.label == "Reading printer status…")
    #expect(StudioMenuRow.unavailable.label == "Studio unavailable")
    #expect(StudioMenuRow.rows(devices: [], statuses: [:]) == [.empty])
    #expect(StudioMenuRow.empty.destination == .page(.devices))
    let first = StudioRecord(["id": .int(7), "name": .string("Color bench")])
    let second = StudioRecord(["id": .int(11), "name": .string("Color bench")])
    let rows = StudioMenuRow.rows(devices: [first, second], statuses: ["11": ["connection": .string("offline")]])
    #expect(rows.map(\.destination) == [.printer(7), .printer(11)])
    #expect(rows[0].id != rows[1].id)
    #expect(StudioMenuDestination.printer(11).page == .devices)
    let selected = StudioPrinterNavigation(printerID: 11)
    let repeated = StudioPrinterNavigation(printerID: 11)
    #expect(selected.route == "devices/11")
    #expect(selected.route == repeated.route && selected.requestID != repeated.requestID)
}

private final class MenuHTTPFixture: URLProtocol, @unchecked Sendable {
    struct State: Sendable {
        var progress = 42
        var endpoints: [String] = []
        var available = true
    }
    static let state = Mutex(State())

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let data: String? = Self.state.withLock { state in
            state.endpoints.append(url.path)
            guard state.available else { return nil }
            return switch url.path {
            case "/api/v1/health":
                #"{"service":"lab-studio","api":1,"demo":true}"#
            case "/api/v1/sync/snapshot":
                #"{"studio_id":"test","cursor":1,"collections":{},"swatch_style":{},"stand_style":{}}"#
            case "/api/v1/sync/changes":
                #"{"studio_id":"test","cursor":1,"reset":false}"#
            case "/api/v1/devices":
                #"[{"id":34,"version":1,"name":"Color bench"}]"#
            case "/api/v1/printer-status":
                """
                {"34":{"connection":"demo","report":{"state":"RUNNING","progress":\(state.progress)}}}
                """
            default:
                nil
            }
        }
        guard let data, let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                                      headerFields: ["Content-Type": "application/json"]) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(data.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
@Test func menuPollsBothEndpointsAndRecoversWithoutAWindow() async throws {
    MenuHTTPFixture.state.withLock { $0 = .init() }
    let cache = FileManager.default.temporaryDirectory.appending(path: "StudioMenuTests-" + UUID().uuidString)
    let studio = StudioWorkspace(cacheDirectory: cache) { origin in
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MenuHTTPFixture.self]
        return StudioAPI(origin: origin, configuration: config)
    }
    let monitor = StudioMenuMonitor(interval: .milliseconds(25), menuEnabled: { true })
    defer {
        monitor.stop()
        studio.stop()
        try? FileManager.default.removeItem(at: cache)
    }
    #expect(monitor.currentRows(studio) == [.unavailable])
    await studio.open(.connected, address: "127.0.0.1:30234")
    #expect(monitor.currentRows(studio) == [.reading])
    var startCount = 0

    monitor.start(studio: studio) { startCount += 1 }
    monitor.start(studio: studio) { startCount += 1 }
    try await waitUntil {
        monitor.currentRows(studio).first?.label == "Color bench  ·  Demo · Printing 42%"
    }
    #expect(startCount == 1)
    #expect(MenuHTTPFixture.state.withLock { $0.endpoints.contains("/api/v1/devices") })
    #expect(MenuHTTPFixture.state.withLock { $0.endpoints.contains("/api/v1/printer-status") })
    #expect(monitor.currentRows(studio).first?.destination == .printer(34))

    MenuHTTPFixture.state.withLock { $0.available = false }
    try await waitUntil { monitor.currentRows(studio) == [.unavailable] }
    MenuHTTPFixture.state.withLock { $0.available = true; $0.progress = 77 }
    try await waitUntil {
        monitor.currentRows(studio).first?.label == "Color bench  ·  Demo · Printing 77%"
    }
}

@MainActor
private func waitUntil(_ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(3)
    while !condition(), ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(15))
    }
    try #require(condition())
}
