import Foundation

nonisolated struct StudioWidgetSnapshot: Codable, Equatable, Sendable {
    struct Filament: Codable, Equatable, Sendable {
        let name: String
        let colorHex: String

        init(name: String, colorHex: String) {
            self.name = StudioWidgetSnapshot.shortLabel(name, fallback: "Filament")
            let value = colorHex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
            self.colorHex = value.count == 6 && UInt32(value, radix: 16) != nil ? value : "96918A"
        }
    }

    struct Printer: Codable, Equatable, Sendable, Identifiable {
        enum Phase: String, Codable, Hashable, Sendable {
            case printing, paused, idle, offline, unknown

            var title: String {
                switch self {
                case .printing: "Printing"
                case .paused: "Paused"
                case .idle: "Idle"
                case .offline: "Offline"
                case .unknown: "Status unavailable"
                }
            }

            var hasActiveJob: Bool { self == .printing || self == .paused }
        }

        let id: String
        let name: String
        let phase: Phase
        let progress: Int?

        init(id: String, name: String, phase: Phase, progress: Int?) {
            self.id = String(id.unicodeScalars.prefix(128))
            self.name = StudioWidgetSnapshot.shortLabel(name, fallback: "Printer")
            self.phase = phase
            self.progress = phase.hasActiveJob ? progress.map { min(100, max(0, $0)) } : nil
        }
    }

    let observedAt: Date
    let filamentCount: Int
    let swatchedCount: Int
    let deviceCount: Int
    let featuredFilament: Filament?
    let printers: [Printer]
    let isDemo: Bool

    init(observedAt: Date, filamentCount: Int, swatchedCount: Int, deviceCount: Int,
         featuredFilament: Filament?, printers: [Printer], isDemo: Bool) {
        self.observedAt = observedAt
        self.filamentCount = max(0, filamentCount)
        self.swatchedCount = min(self.filamentCount, max(0, swatchedCount))
        self.deviceCount = max(0, deviceCount)
        self.featuredFilament = featuredFilament
        self.printers = printers
        self.isDemo = isDemo
    }

    var featuredPrinter: Printer? {
        printers.first { $0.phase.hasActiveJob } ?? printers.first
    }

    var staleDate: Date { observedAt.addingTimeInterval(15 * 60) }

    var widgetPayload: Self {
        // The widget needs one report. Keep other printers available to in-app Live Activities only.
        Self(observedAt: observedAt, filamentCount: filamentCount, swatchedCount: swatchedCount, deviceCount: deviceCount,
             featuredFilament: featuredFilament, printers: [featuredPrinter].compactMap { $0 }, isDemo: isDemo)
    }

    func hasSameWidgetContent(as other: Self) -> Bool {
        filamentCount == other.filamentCount && swatchedCount == other.swatchedCount &&
            deviceCount == other.deviceCount && featuredFilament == other.featuredFilament &&
            featuredPrinter == other.featuredPrinter && isDemo == other.isDemo
    }

    private static func shortLabel(_ value: String, fallback: String) -> String {
        let line = String(value.unicodeScalars.prefix(128)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return line.isEmpty ? fallback : line
    }
}

nonisolated enum StudioWidgetStore {
    static let groupInfoKey = "LabStudioAppGroupIdentifier"

    static func load() -> StudioWidgetSnapshot? {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(StudioWidgetSnapshot.self, from: data)
    }

    @discardableResult
    static func store(_ snapshot: StudioWidgetSnapshot?) throws -> Bool {
        guard let url = fileURL else { return false }
        if let snapshot {
            let data = try JSONEncoder().encode(snapshot.widgetPayload)
            try data.write(to: url, options: .atomic)
        } else if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        } else {
            return false
        }
        return true
    }

    private static var fileURL: URL? {
        guard let identifier = Bundle.main.object(forInfoDictionaryKey: groupInfoKey) as? String,
              identifier.hasPrefix("group.") else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier)?
            .appendingPathComponent("studio-widget-snapshot.json")
    }
}

nonisolated enum StudioShortcutRoute: String, Sendable {
    case library, bench, devices

    static let didRequest = Notification.Name("LabStudio.ShortcutRouteRequested")
    private static let pendingKey = "LabStudio.PendingShortcutRoute"

    var url: URL {
        // Each case is a literal valid authority of the Lab Studio custom URL scheme.
        URL(string: "labstudio://\(rawValue)")!
    }

    init?(url: URL) {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "labstudio", let destination = components.host,
              components.user == nil, components.password == nil, components.port == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/" else { return nil }
        self.init(rawValue: destination.lowercased())
    }

    @MainActor
    func request() {
        UserDefaults.standard.set(rawValue, forKey: Self.pendingKey)
        NotificationCenter.default.post(name: Self.didRequest, object: nil)
    }

    @MainActor
    static func takePending() -> Self? {
        guard let value = UserDefaults.standard.string(forKey: pendingKey) else { return nil }
        UserDefaults.standard.removeObject(forKey: pendingKey)
        return Self(rawValue: value)
    }
}
#if os(iOS)
import ActivityKit

nonisolated struct StudioPrintActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable, Sendable {
        let phase: StudioWidgetSnapshot.Printer.Phase
        let progress: Int?
        let reportedAt: Date
    }

    let printerID: String
    let printerName: String
    let isDemo: Bool

    static let freshness: TimeInterval = 2 * 60
}
#endif
