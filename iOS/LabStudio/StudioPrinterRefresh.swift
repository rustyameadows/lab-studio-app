import CryptoKit
import Foundation

nonisolated struct StudioPrinterRefreshTarget: Codable, Equatable, Sendable {
    let origin: URL
    let studioID: String

    init?(origin: URL?, studioID: String?) {
        guard let origin, let studioID, UUID(uuidString: studioID) != nil else { return nil }
        self.origin = origin
        self.studioID = studioID
    }

    func read(using api: StudioAPI) async throws -> StudioScopedPrinterReports {
        guard origin == api.origin else { throw StudioAPIError.studioChanged }
        let result = try await api.transfer("sync/printer-status",
                                            query: [URLQueryItem(name: "studio_id", value: studioID)],
                                            timeout: 8)
        let reports = try JSONDecoder().decode(StudioScopedPrinterReports.self, from: result.data)
        guard reports.studioID == studioID else { throw StudioAPIError.studioChanged }
        return reports
    }

    static func readOnlyPairing(from pairing: StudioPeerPairing) -> StudioPeerPairing {
        let token = HMAC<SHA256>.authenticationCode(for: Data("lab-studio/printer-status/v1".utf8),
                                                      using: SymmetricKey(data: Data(pairing.token.utf8)))
        return StudioPeerPairing(fingerprint: pairing.fingerprint,
                                 token: token.map { String(format: "%02x", $0) }.joined())
    }
}

nonisolated struct StudioScopedPrinterReports: Decodable, Sendable {
    let studioID: String
    let demo: Bool
    let reports: [String: StudioFields]

    enum CodingKeys: String, CodingKey {
        case studioID = "studio_id"
        case demo, reports
    }

    func applying(to snapshot: StudioWidgetSnapshot, at date: Date) -> StudioWidgetSnapshot? {
        guard snapshot.studioKey == studioID, snapshot.isDemo == demo,
              date >= snapshot.printerCaptureDate else { return nil }
        let refreshed = snapshot.printers.map { printer in
            guard let fields = reports[printer.id] else { return printer }
            return StudioWidgetSnapshot.Printer(id: printer.id, name: printer.name, status: fields, observedAt: date)
        }
        return StudioWidgetSnapshot(observedAt: snapshot.observedAt, filamentCount: snapshot.filamentCount,
                                    swatchedCount: snapshot.swatchedCount, deviceCount: snapshot.deviceCount,
                                    featuredFilament: snapshot.featuredFilament, printers: refreshed, isDemo: snapshot.isDemo,
                                    studioKey: snapshot.studioKey, printerObservedAt: date)
    }
}

extension StudioWidgetSnapshot.Printer {
    nonisolated init(id: String, name: String, status: StudioFields, observedAt: Date) {
        let report = status["report"]?.object ?? [:]
        self.init(id: id, name: name, connection: status["connection"]?.string, state: report["state"]?.string,
                  progress: report["progress"]?.int, seenAt: status["seen_at"]?.string, observedAt: observedAt)
    }
}
