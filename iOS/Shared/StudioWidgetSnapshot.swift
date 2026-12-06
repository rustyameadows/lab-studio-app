import CryptoKit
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
            case printing, paused, idle, finished, failed, offline, stale, unknown

            var title: String {
                switch self {
                case .printing: "Printing"
                case .paused: "Paused"
                case .idle: "Idle"
                case .finished: "Finished"
                case .failed: "Failed"
                case .offline: "Offline"
                case .stale: "Status is stale"
                case .unknown: "Status unavailable"
                }
            }

            var hasActiveJob: Bool { self == .printing || self == .paused }
            var hasEndedJob: Bool { self == .finished || self == .failed }
            var needsFreshReport: Bool { hasActiveJob || hasEndedJob || self == .idle }
        }

        enum ActivityChange: Equatable, Sendable {
            case update(Date)
            case end(Date)
        }

        let id: String
        let name: String
        let phase: Phase
        let progress: Int?
        let reportedAt: Date?

        // Match the host's printer heartbeat expiry instead of stretching the library snapshot's age.
        static let freshness: TimeInterval = 90

        init(id: String, name: String, phase: Phase, progress: Int?, reportedAt: Date? = nil) {
            self.id = String(id.unicodeScalars.prefix(128))
            self.name = StudioWidgetSnapshot.shortLabel(name, fallback: "Printer")
            self.phase = phase
            self.progress = phase.hasActiveJob ? progress.map { min(100, max(0, $0)) } : nil
            self.reportedAt = reportedAt
        }

        init(id: String, name: String, connection: String?, state: String?, progress: Int?, seenAt: String?, observedAt: Date) {
            let phase: Phase
            switch connection {
            case "offline": phase = .offline
            case "stale": phase = .stale
            case "live", "demo":
                switch state {
                case "RUNNING": phase = .printing
                case "PAUSE", "PAUSED": phase = .paused
                case "IDLE": phase = .idle
                case "FINISH": phase = .finished
                case "FAILED": phase = .failed
                default: phase = .unknown
                }
            default: phase = .unknown
            }
            let date = Self.parseReportDate(seenAt) ?? (connection == "demo" && seenAt == nil ? observedAt : nil)
            self.init(id: id, name: name, phase: phase, progress: progress, reportedAt: date)
        }

        private static func parseReportDate(_ timestamp: String?) -> Date? {
            guard let timestamp else { return nil }
            return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(timestamp))
                ?? (try? Date.ISO8601FormatStyle().parse(timestamp))
        }

        var staleDate: Date? {
            guard phase.needsFreshReport else { return nil }
            return reportedAt?.addingTimeInterval(Self.freshness)
        }

        func freshReportDate(at date: Date) -> Date? {
            guard phase.needsFreshReport, let reportedAt else { return nil }
            let age = date.timeIntervalSince(reportedAt)
            // The host and phone clocks can differ slightly at the point of the request.
            return (-5..<Self.freshness).contains(age) ? reportedAt : nil
        }

        func displayPhase(at date: Date) -> Phase {
            phase.needsFreshReport && freshReportDate(at: date) == nil ? .stale : phase
        }

        func activityChange(after previousReport: Date, phase previousPhase: Phase,
                            progress previousProgress: Int?, at now: Date) -> ActivityChange? {
            guard let date = freshReportDate(at: now), date > previousReport else { return nil }
            if phase == .idle || phase.hasEndedJob { return .end(date) }
            if phase.hasActiveJob && (phase != previousPhase || progress != previousProgress ||
                                        now.timeIntervalSince(previousReport) >= 60) {
                return .update(date)
            }
            return nil
        }

        func hasSameWidgetContent(as other: Self, at date: Date, otherDate: Date) -> Bool {
            let visiblePhase = displayPhase(at: date)
            let otherPhase = other.displayPhase(at: otherDate)
            return id == other.id && name == other.name && visiblePhase == otherPhase &&
                (visiblePhase.hasActiveJob ? progress == other.progress : true) &&
                (reportedAt == nil) == (other.reportedAt == nil)
        }
    }

    let observedAt: Date
    let filamentCount: Int
    let swatchedCount: Int
    let deviceCount: Int
    let featuredFilament: Filament?
    let printers: [Printer]
    let isDemo: Bool
    let studioKey: String?
    let printerObservedAt: Date?

    init(observedAt: Date, filamentCount: Int, swatchedCount: Int, deviceCount: Int,
         featuredFilament: Filament?, printers: [Printer], isDemo: Bool, studioKey: String? = nil,
         printerObservedAt: Date? = nil) {
        self.observedAt = observedAt
        self.filamentCount = max(0, filamentCount)
        self.swatchedCount = min(self.filamentCount, max(0, swatchedCount))
        self.deviceCount = max(0, deviceCount)
        self.featuredFilament = featuredFilament
        self.printers = printers
        self.isDemo = isDemo
        self.studioKey = studioKey
        self.printerObservedAt = printerObservedAt
    }

    static func scope(studioID: String?, origin: URL?) -> String? {
        if let studioID, !studioID.isEmpty { return studioID }
        guard let origin else { return nil }
        let hash = SHA256.hash(data: Data(origin.absoluteString.utf8))
        return "legacy-" + hash.map { String(format: "%02x", $0) }.joined()
    }

    var printerCaptureDate: Date { printerObservedAt ?? observedAt }

    var featuredPrinter: Printer? {
        printers.first { $0.displayPhase(at: printerCaptureDate).hasActiveJob }
            ?? printers.first { $0.displayPhase(at: printerCaptureDate).hasEndedJob }
            ?? printers.first
    }

    var staleDate: Date { observedAt.addingTimeInterval(15 * 60) }

    func widgetSelection(for printer: Printer) -> StudioWidgetPrinterSelection? {
        StudioWidgetPrinterSelection(studioKey: studioKey, recordID: Int(printer.id))
    }

    func printer(forWidgetSelection identifier: String?) -> Printer? {
        guard let identifier else { return featuredPrinter }
        return printers.first { widgetSelection(for: $0)?.id == identifier }
    }

    func hasSameWidgetContent(as other: Self) -> Bool {
        let samePrinters = printers.elementsEqual(other.printers) { printer, previous in
            printer.hasSameWidgetContent(as: previous, at: printerCaptureDate, otherDate: other.printerCaptureDate)
        }
        return filamentCount == other.filamentCount && swatchedCount == other.swatchedCount &&
            deviceCount == other.deviceCount && featuredFilament == other.featuredFilament &&
            samePrinters && isDemo == other.isDemo && studioKey == other.studioKey
    }

    func shouldPublishWidget(replacing previous: Self) -> Bool {
        if studioKey != previous.studioKey { return true }
        guard observedAt >= previous.observedAt, printerCaptureDate >= previous.printerCaptureDate else { return false }
        if !hasSameWidgetContent(as: previous) || observedAt >= previous.staleDate.addingTimeInterval(-60) {
            return true
        }
        return zip(printers, previous.printers).contains { printer, prior in
            guard let report = printer.freshReportDate(at: printerCaptureDate), let priorReport = prior.reportedAt,
                  report > priorReport, let expiry = prior.staleDate else { return false }
            return printerCaptureDate >= expiry.addingTimeInterval(-30)
        }
    }

    private static func shortLabel(_ value: String, fallback: String) -> String {
        let line = String(value.unicodeScalars.prefix(128)).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return line.isEmpty ? fallback : line
    }
}

nonisolated enum StudioWidgetStore {
    enum Status {
        case missingAppGroup
        case groupUnavailable
        case awaitingSnapshot
        case published(Date)
    }

    static let groupInfoKey = "LabStudioAppGroupIdentifier"

    static func status(for studioKey: String?) -> Status {
        guard groupIdentifier != nil else { return .missingAppGroup }
        guard let fileURL else { return .groupUnavailable }
        guard let snapshot = load(from: fileURL), snapshot.studioKey == studioKey else {
            return .awaitingSnapshot
        }
        return .published(snapshot.observedAt)
    }

    static func load() -> StudioWidgetSnapshot? {
        guard let fileURL else { return nil }
        return load(from: fileURL)
    }

    private static func load(from url: URL) -> StudioWidgetSnapshot? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(StudioWidgetSnapshot.self, from: data)
    }

    @discardableResult
    static func store(_ snapshot: StudioWidgetSnapshot?) throws -> Bool {
        guard let url = fileURL else { return false }
        if let snapshot {
            let data = try JSONEncoder().encode(snapshot)
            try data.write(to: url, options: .atomic)
        } else if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        } else {
            return false
        }
        return true
    }

    private static var fileURL: URL? {
        guard let groupIdentifier else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupIdentifier)?
            .appendingPathComponent("studio-widget-snapshot.json")
    }

    private static var groupIdentifier: String? {
        guard let identifier = Bundle.main.object(forInfoDictionaryKey: groupInfoKey) as? String,
              identifier.hasPrefix("group."), identifier != "group." else { return nil }
        return identifier
    }
}

nonisolated struct StudioWidgetPrinterSelection: Hashable, Sendable {
    let studioKey: String
    let recordID: Int

    init?(studioKey: String?, recordID: Int?) {
        guard let studioKey, (1...96).contains(studioKey.utf8.count),
              studioKey.utf8.allSatisfy({ $0 == 45 || (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) }),
              let recordID, recordID > 0 else { return nil }
        self.studioKey = studioKey
        self.recordID = recordID
    }

    init?(id: String) {
        let parts = id.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        self.init(studioKey: String(parts[0]), recordID: Int(parts[1]))
        guard self.id == id else { return nil }
    }

    var id: String { "\(studioKey)/\(recordID)" }

    var url: URL {
        // Both route components have been checked to contain only URL path characters.
        URL(string: "labstudio://printer/\(id)")!
    }

    init?(url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "labstudio", parts.host?.lowercased() == "printer",
              parts.user == nil, parts.password == nil, parts.port == nil, parts.query == nil, parts.fragment == nil,
              parts.percentEncodedPath.hasPrefix("/") else { return nil }
        self.init(id: String(parts.percentEncodedPath.dropFirst()))
    }
}

nonisolated enum StudioShortcutRoute: String, CaseIterable, Sendable {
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

    init?(quickActionType: String) {
        let prefix = "labstudio."
        guard quickActionType.hasPrefix(prefix) else { return nil }
        self.init(rawValue: String(quickActionType.dropFirst(prefix.count)))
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
    let studioKey: String?

    static let freshness = StudioWidgetSnapshot.Printer.freshness
}
#endif
