import AppKit
import Foundation
import Observation
import SwiftUI

enum StudioMenuDestination: Equatable {
    case page(StudioPage)
    case printer(Int)

    var page: StudioPage {
        switch self {
        case .page(let page): page
        case .printer: .devices
        }
    }
}

struct StudioPrinterNavigation: Equatable {
    let printerID: Int
    var requestID = UUID()

    var route: String { "devices/\(printerID)" }

}

enum StudioMenuPreference {
    static let key = "showPrinterMenu"

    static func isEnabled(in preferences: UserDefaults = .standard) -> Bool {
        preferences.object(forKey: key) as? Bool ?? true
    }
}

final class StudioApplicationDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        !StudioMenuPreference.isEnabled()
    }
}

struct StudioMenuRow: Equatable, Identifiable {
    let label: String
    let destination: StudioMenuDestination?
    var id: String {
        switch destination {
        case .printer(let id): "printer/\(id)"
        case .page(let page): page.rawValue
        case nil: "status"
        }
    }

    static let reading = Self(label: "Reading printer status…", destination: nil)
    static let unavailable = Self(label: "Studio unavailable", destination: nil)
    static let empty = Self(label: "No printers · Open Devices", destination: .page(.devices))

    static func read(_ api: StudioAPI) async throws -> [Self] {
        async let devices: [StudioRecord] = api.read("devices")
        async let statuses: [String: StudioFields] = api.read("printer-status")
        return try await rows(devices: devices, statuses: statuses)
    }

    static func rows(devices: [StudioRecord], statuses: [String: StudioFields]) -> [Self] {
        let result = devices.compactMap { device -> Self? in
            guard let id = device.recordID, id > 0 else { return nil }
            return Self(label: printerLabel(device.title, status: statuses[String(id)] ?? [:]),
                        destination: .printer(id))
        }
        return result.isEmpty ? [empty] : result
    }

    static func printerLabel(_ name: String, status: StudioFields) -> String {
        let connection = status["connection"]?.string ?? ""
        var label: String
        if connection == "live" || connection == "demo" {
            let report = status["report"]?.object ?? [:]
            let state = report["state"]?.string ?? ""
            label = state.isEmpty ? "Connected" : stateNames[state] ?? state
            if ["RUNNING", "PAUSE", "PAUSED"].contains(state),
               let progress = report["progress"]?.number ?? report["progress"]?.string.flatMap(Double.init),
               progress.isFinite {
                let value = progress.formatted(.number.locale(Locale(identifier: "en_US_POSIX")).grouping(.never))
                label += " \(value)%"
            }
            if connection == "demo" { label = "Demo · " + label }
        } else {
            label = switch connection {
            case "unpaired": "Not paired"
            case "connecting": "Connecting…"
            case "offline": "Offline"
            case "stale": "Status is stale"
            default: "Status unavailable"
            }
        }
        return "\(name)  ·  \(label)"
    }

    private static let stateNames = [
        "IDLE": "Idle", "RUNNING": "Printing", "PAUSE": "Paused", "PAUSED": "Paused",
        "FINISH": "Finished", "FAILED": "Failed", "PREPARE": "Preparing",
        "SLICING": "Slicing", "INIT": "Initializing"
    ]
}

@MainActor
@Observable
final class StudioMenuMonitor {
    private struct Source: Equatable {
        let connectionID: UUID
        let origin: URL
        let studioID: String?
    }

    private var rows: [StudioMenuRow] = [.reading]
    private var source: Source?
    @ObservationIgnored private var fetching: UUID?
    @ObservationIgnored private var poller: Task<Void, Never>?
    @ObservationIgnored private var terminationObserver: (any NSObjectProtocol)?
    private let interval: Duration
    private let menuEnabled: @MainActor () -> Bool

    init(interval: Duration = .seconds(5), menuEnabled: @escaping @MainActor () -> Bool = {
        StudioMenuPreference.isEnabled()
    }) {
        self.interval = interval
        self.menuEnabled = menuEnabled
    }

    func start(studio: StudioWorkspace, launch: @escaping @MainActor () async -> Void) {
        guard poller == nil else { return }
        terminationObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: .main
        ) { [weak self, weak studio] _ in
            MainActor.assumeIsolated {
                self?.stop()
                studio?.stop()
            }
        }
        let interval = self.interval
        poller = Task { [weak self, weak studio] in
            await launch()
            guard !Task.isCancelled else { return }
            if let studio { await self?.refreshRows(studio) }
            while !Task.isCancelled {
                do { try await Task.sleep(for: interval) }
                catch { return }
                guard let studio, self != nil else { return }
                await studio.refresh()
                await self?.refreshRows(studio)
            }
        }
    }

    func stop() {
        poller?.cancel()
        poller = nil
        fetching = nil
        if let terminationObserver { NotificationCenter.default.removeObserver(terminationObserver) }
        terminationObserver = nil
    }

    func currentRows(_ studio: StudioWorkspace) -> [StudioMenuRow] {
        if studio.opening { return [.reading] }
        guard studio.online, let api = studio.api else { return [.unavailable] }
        let current = Source(connectionID: studio.connectionID, origin: api.origin, studioID: studio.studioID)
        return source == current ? rows : [.reading]
    }

    func refreshRows(_ studio: StudioWorkspace) async {
        guard let api = studio.api, studio.online else {
            source = nil
            return
        }
        guard !studio.opening, fetching == nil, menuEnabled() else { return }
        let current = Source(connectionID: studio.connectionID, origin: api.origin, studioID: studio.studioID)
        let request = UUID()
        fetching = request
        defer { if fetching == request { fetching = nil } }
        let latest: [StudioMenuRow]
        do { latest = try await StudioMenuRow.read(api) }
        catch { latest = [.unavailable] }
        guard !Task.isCancelled, fetching == request, studio.online,
              studio.connectionID == current.connectionID, studio.api?.origin == current.origin,
              studio.studioID == current.studioID else { return }
        source = current
        rows = latest
    }
}

struct StudioMenu: View {
    @Environment(\.openWindow) private var openWindow
    let studio: StudioWorkspace
    let monitor: StudioMenuMonitor
    @Binding var page: StudioPage?

    var body: some View {
        Group {
            ForEach(monitor.currentRows(studio)) { row in
                if let destination = row.destination {
                    Button(row.label) { go(destination) }
                } else {
                    Button(row.label) {}
                        .disabled(true)
                }
            }
            Divider()
            Button("Filament library") { go(.page(.library)) }
            Button("Swatch bench") { go(.page(.bench)) }
            Divider()
            Button("Quit Lab Studio") { NSApp.terminate(nil) }
        }
        .task { await monitor.refreshRows(studio) }
    }

    private func go(_ destination: StudioMenuDestination) {
        if case .printer(let id) = destination {
            studio.printerNavigation = StudioPrinterNavigation(printerID: id)
        } else {
            studio.printerNavigation = nil
        }
        page = destination.page
        NSApp.activate()
        openWindow(id: "studio")
    }
}
