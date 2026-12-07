import CryptoKit
import Foundation
import Observation

nonisolated struct PhonePreviewScope: Equatable, Sendable {
    let studio: String
    let cursor: Int
    let copyID: UUID
}

nonisolated struct PhonePreview {
    let data: Data
    let response: HTTPURLResponse?
}

nonisolated enum PhonePreviewMethod: String, Sendable {
    case get = "GET"
    case post = "POST"
}

nonisolated struct StudioPrintQueue: Decodable, Sendable {
    struct Printer: Decodable, Identifiable, Sendable {
        let id: Int
        let name: String
    }

    struct Job: Decodable, Identifiable, Sendable {
        let id: Int
        let name: String
        let phase: String
        let printerID: Int?
        let printerName: String
        let progress: Double?
        let filament: String?
        let printedOn: String?
        let endedAt: Double?
        let hasFile: Bool?
        let previewURL: String?

        enum CodingKeys: String, CodingKey {
            case id, name, phase, progress, filament
            case printerID = "printer_id", printerName = "printer_name"
            case printedOn = "printed_on", endedAt = "ended_at"
            case hasFile = "has_file", previewURL = "preview_url"
        }

        var phaseTitle: String {
            switch phase {
            case "queued": "Waiting"
            case "sent": "Sent to printer"
            case "unknown": "Status unknown"
            default: phase.replacingOccurrences(of: "_", with: " ").capitalized
            }
        }

        var progressFraction: Double? {
            guard ["printing", "paused", "preparing"].contains(phase), let progress, (0...100).contains(progress) else { return nil }
            return progress / 100
        }
        var endedOn: Date? { endedAt.map(Date.init(timeIntervalSince1970:)) }
        var plateResource: String? {
            guard id > 0, hasFile == true, let printerID, printerID > 0 else { return nil }
            return "devices/\(printerID)/queue/\(id)/file"
        }
        var previewResource: String? {
            if id > 0 && hasFile == true { return "print-queue/\(id)/preview" }
            guard id < 0, let previewURL,
                  previewURL.range(of: "^/api/v1/filaments/[1-9][0-9]*/prints/[1-9][0-9]*/photo$", options: .regularExpression) != nil else { return nil }
            return String(previewURL.dropFirst("/api/v1/".count))
        }
    }

    let printers: [Printer]
    let current: [Job]
    let queue: [Job]
    var history: [Job]
    var before: String?
}

nonisolated struct StudioReplacement: LocalizedError, Equatable, Sendable {
    let origin: URL
    let originalStudioID: String
    let replacementStudioID: String
    let pendingIDs: [UUID]
    let nearbyDeviceID: String?

    var errorDescription: String? { "This address now opens a different Studio." }
}

nonisolated struct StudioObservationAttempt {
    private var previousFields: StudioFields?
    private var previousStudio: String?
    private var operationID = UUID()

    mutating func operation(for fields: StudioFields, studio: String) -> UUID {
        if fields != previousFields || studio != previousStudio {
            previousFields = fields
            previousStudio = studio
            operationID = UUID()
        }
        return operationID
    }
}

nonisolated enum StudioObservationIssue: LocalizedError {
    case unconfirmed(retrySafe: Bool)

    var errorDescription: String? {
        switch self {
        case .unconfirmed(true): "Studio could not confirm the save. Tap Save to retry this record."
        case .unconfirmed(false): "Studio could not confirm the save. Check the existing history before starting another record."
        }
    }
}

nonisolated enum StudioSlicerKind: String {
    case swatch, stand, comparison, model, palette

    func hostFields(_ input: StudioFields) -> StudioFields {
        var fields = input
        fields.removeValue(forKey: "kind")
        switch self {
        case .swatch:
            if let revision = fields.removeValue(forKey: "house_version") {
                fields["version"] = revision
            }
        case .comparison:
            break
        case .stand, .model, .palette:
            fields["kind"] = .string(rawValue)
        }
        return fields
    }
}

@MainActor
@Observable
final class PhoneStudio {
    private nonisolated static let collections = ["filaments", "parts", "palettes", "devices", "preferences", "custom-swatches"]

    private struct LocalCopy: Codable {
        let snapshot: StudioSnapshot
        let pending: [StudioMutation]
        let mutationBaselines: [UUID: StudioFields]?
        let rejections: [UUID: Rejection]?
        let capturedAt: Date?
        let separatelyLoadedPrints: [Int: [StudioRecord]]?
        let surfaceSamples: [Int: [StudioFields]]?
        let legacyPhotoScope: UUID?
        let previewCopyID: UUID?

        var studioID: String? { snapshot.studioID.isEmpty ? nil : snapshot.studioID }
    }

    private struct CacheAlias: Codable {
        let studioID: String?
    }

    private struct Rejection: Codable, Equatable {
        let status: Int
        let message: String
    }

    struct RejectedEdit: Identifiable {
        let change: StudioMutation
        let message: String
        var id: UUID { change.id }
    }

    private let cacheDirectory: URL
    private let photoCache: PhonePhotoCache
    private let previewCache: PhonePreviewCache
    private let pairingStore: StudioPairingStore
    private var endpoint: StudioEndpoint?
    private var snapshot: StudioSnapshot? {
        didSet {
            if snapshot != oldValue { previewCopyID = UUID() }
        }
    }
    private var previewCopyID = UUID()
    private var legacyPhotoScope = UUID()
    private var separatelyLoadedPrints: [Int: [StudioRecord]] = [:]
    private var surfaceSampleHistory: [Int: [StudioFields]] = [:]
    @ObservationIgnored private var printHistoryReads: [Int: UUID] = [:]
    @ObservationIgnored private var surfaceSampleReads: [Int: UUID] = [:]
    private var profiles: [String: StudioFields] = [:]
    private var detectedHostSlicer: String?
    private var retrySafeObservations = false
    private var unconfirmedObservationStudios: [UUID: String] = [:]
    private var reading = false
    private var sending = false
    private var needsOriginalHost = false
    private var generation = UUID()
    private var mutationBaselines: [UUID: StudioFields] = [:]
    private var confirmedFilamentIDs: [String: Int] = [:]
    private var rejections: [UUID: Rejection] = [:]
    @ObservationIgnored private var networkIdleWaiters: [CheckedContinuation<Void, Never>] = []

    private(set) var api: StudioAPI?
    private(set) var connectionID = UUID()
    private(set) var online = false
    private(set) var opening = false
    private(set) var demo = false
    private(set) var printerStatus: [String: StudioFields] = [:]
    private(set) var catalog: StudioFields = [:]
    private(set) var pending: [StudioMutation] = []
    private(set) var conflict: StudioMutation?
    private(set) var conflictReason: String?
    private(set) var problem: String?
    private(set) var lastUpdated: Date?
    var requestedBenchSpool: String?

    init(cacheDirectory: URL? = nil, pairingStore: StudioPairingStore = .keychain) {
        self.cacheDirectory = cacheDirectory ?? URL.applicationSupportDirectory.appending(path: "Studio Copies", directoryHint: .isDirectory)
        photoCache = PhonePhotoCache(directory: (cacheDirectory ?? .cachesDirectory)
            .appending(path: "Studio Photos", directoryHint: .isDirectory))
        previewCache = PhonePreviewCache(directory: (cacheDirectory ?? .cachesDirectory)
            .appending(path: "Studio Previews", directoryHint: .isDirectory))
        self.pairingStore = pairingStore
        if let file = Bundle.main.url(forResource: "spool-catalog", withExtension: "json"),
           let bytes = try? Data(contentsOf: file), let catalog = try? JSONDecoder().decode(StudioFields.self, from: bytes) {
            applyCatalog(catalog)
        }
    }

    var hasStudio: Bool { snapshot != nil }
    var swatchStyle: StudioFields { snapshot?.swatchStyle ?? [:] }
    var standStyle: StudioFields { snapshot?.standStyle ?? [:] }
    var selectedAddress: String { endpoint?.origin.absoluteString ?? "" }
    // The Linux Nearby grant authorizes the full Studio. Background refresh
    // can use only the legacy gateway's separate printer-status credential.
    var backgroundPrinterOrigin: URL? {
        guard endpoint?.pairing?.nearbyStudioID == nil else { return nil }
        return api?.origin
    }
    var studioID: String? { snapshot.flatMap { $0.studioID.isEmpty ? nil : $0.studioID } }
    var usesLegacyHost: Bool { hasStudio && studioID == nil }
    var surfaceSampleCursor: Int? { usesLegacyHost ? nil : snapshot?.cursor }
    var hostSlicerName: String? {
        online && !opening && !demo && endpoint?.pairing != nil ? detectedHostSlicer : nil
    }
    var rejectedEdits: [RejectedEdit] {
        pending.compactMap { change in rejections[change.id].map { RejectedEdit(change: change, message: $0.message) } }
    }

    func records(_ collection: String) -> [StudioRecord] {
        var rows = snapshot?.collections[collection] ?? []
        for mutation in pending where mutation.collection == collection && rejections[mutation.id] == nil {
            switch mutation.method {
            case "POST":
                var fields = mutation.body ?? [:]
                fields["id"] = .string(mutation.id.uuidString)
                fields["pending"] = .bool(true)
                rows.append(StudioRecord(fields))
            case "PUT":
                if let index = rows.firstIndex(where: { $0.recordID == mutation.recordID }) {
                    rows[index].fields.merge(mutation.body ?? [:], uniquingKeysWith: { _, new in new })
                    rows[index].fields["pending"] = .bool(true)
                }
            case "DELETE":
                rows.removeAll { $0.recordID == mutation.recordID }
            default: break
            }
        }
        return rows
    }

    func hasPendingChanges(in collection: String, ids: Set<Int>? = nil, fields: Set<String>,
                           including: (StudioRecord) -> Bool = { _ in true }) -> Bool {
        guard pending.contains(where: { $0.collection == collection && rejections[$0.id] == nil }) else { return false }
        func matches(_ row: StudioRecord) -> Bool {
            if let ids {
                guard let id = row.recordID, ids.contains(id) else { return false }
            }
            return including(row)
        }
        let saved = snapshot?.collections[collection]?.filter(matches) ?? []
        let local = records(collection).filter(matches)
        guard saved.map(\.id) == local.map(\.id) else { return true }
        return zip(saved, local).contains { confirmed, projected in
            fields.contains { key in !Self.equivalent(confirmed.fields[key], projected.fields[key], key: key) }
        }
    }

    func swatchBenchRecipe(for filament: StudioRecord?, usingPrintProfile: Bool = false) -> StudioFields? {
        if let filament {
            guard let id = filament.recordID,
                  !hasPendingChanges(in: "filaments", ids: [id], fields: swatchBenchFields(profile: usingPrintProfile)) else {
                return nil
            }
        }
        guard !swatchBenchAccentHasPendingChanges(profile: usingPrintProfile) else { return nil }
        var recipe: StudioFields = ["filament_id": .int(filament?.recordID ?? 0)]
        recipe["house_version"] = swatchStyle["version"]
        recipe["filament_version"] = filament?.version.map(StudioValue.int)
        recipe["text_filament_version"] = swatchBenchAccent?.version.map(StudioValue.int)
        return recipe
    }

    func swatchBenchFilamentID(for selection: String) -> String {
        confirmedFilamentIDs[selection].map(String.init) ?? selection
    }

    func swatchBenchLibraryRecipe(waitingOnly: Bool) -> StudioFields? {
        let fields = swatchBenchFields(profile: false).union(["name", "material", "brand", "location", "swatched"])
        guard !hasPendingChanges(in: "filaments", fields: fields, including: { !waitingOnly || !$0.flag("swatched") }),
              !swatchBenchAccentHasPendingChanges(profile: false) else { return nil }
        var recipe: StudioFields = [:]
        recipe["house_version"] = swatchStyle["version"]
        recipe["text_filament_version"] = swatchBenchAccent?.version.map(StudioValue.int)
        let filaments = records("filaments").filter { !waitingOnly || !$0.flag("swatched") }
        let revisions = filaments.compactMap { filament -> (Int, Int)? in
            guard let id = filament.recordID, let version = filament.version else { return nil }
            return (id, version)
        }
        if revisions.count == filaments.count {
            recipe["expected_filaments"] = .array(revisions.sorted { $0.0 < $1.0 }.map { id, version in
                .object(["id": .int(id), "version": .int(version)])
            })
        }
        if waitingOnly { recipe["pending_only"] = .bool(true) }
        return recipe
    }

    private var swatchBenchMarkings: [String] {
        swatchStyle["fields"]?.array?.compactMap(\.string) ?? (swatchStyle["label"]?.bool == false ? [] : ["id"])
    }

    private var swatchBenchAccent: StudioRecord? {
        guard !swatchBenchMarkings.isEmpty, let id = swatchStyle["text_filament"]?.int else { return nil }
        return records("filaments").first { $0.recordID == id }
    }

    private func swatchBenchFields(profile: Bool) -> Set<String> {
        var fields: Set<String> = ["color"]
        let markings = swatchBenchMarkings
        if markings.contains("brand") { fields.formUnion(["brand", "material_id"]) }
        if markings.contains("material") { fields.formUnion(["material", "material_id"]) }
        if markings.contains("color") { fields.insert("name") }
        if !markings.isEmpty, let text = swatchStyle["text_filament"], text.string != "same" {
            fields.formUnion(["name", "brand", "material"])
        }
        if profile { fields.formUnion(["diameter_mm", "material"]) }
        return fields
    }

    private func swatchBenchAccentHasPendingChanges(profile: Bool) -> Bool {
        guard !swatchBenchMarkings.isEmpty, let accent = swatchStyle["text_filament"]?.int else { return false }
        var fields: Set<String> = ["name", "brand", "material", "color"]
        if profile { fields.insert("diameter_mm") }
        return hasPendingChanges(in: "filaments", ids: [accent], fields: fields)
    }

    func profile(_ id: String) -> StudioFields? { profiles[id] }

    func profileData(_ id: String) -> Data? {
        guard let profile = profiles[id] else { return nil }
        return try? JSONEncoder().encode(profile)
    }

    func previewWaitsForFilamentSync(_ resource: String, body: StudioFields) -> Bool {
        switch resource {
        case "previews/swatch", "previews/markings", "previews/comparison", "previews/stand":
            var ids = Set(body["filament_ids"]?.array?.compactMap(\.int) ?? [])
            if let base = body["filament_id"]?.int { ids.insert(base) }
            let style = swatchStyle.merging(body, uniquingKeysWith: { _, draft in draft })
            let markings = style["fields"]?.array?.compactMap(\.string) ?? (style["label"]?.bool == false ? [] : ["id"])
            var inputs: Set<String> = ["color"]
            if markings.contains("brand") { inputs.formUnion(["brand", "material_id"]) }
            if markings.contains("material") { inputs.formUnion(["material", "material_id"]) }
            if markings.contains("color") { inputs.insert("name") }
            let basePending = !ids.isEmpty && hasPendingChanges(in: "filaments", ids: ids, fields: inputs)
            let accentPending = style["text_filament"]?.int.map { id in
                !markings.isEmpty && hasPendingChanges(in: "filaments", ids: [id], fields: ["color"])
            } ?? false
            return basePending || accentPending
        default:
            return false
        }
    }

    func previewScope(for resource: String) -> PhonePreviewScope? {
        guard !demo, let studioID, let snapshot else { return nil }
        let dependentCollections: Set<String>
        switch resource {
        case "previews/palette": dependentCollections = []
        case let path where path.hasPrefix("spool-designs/"): dependentCollections = []
        case "previews/swatch", "previews/stand", "previews/comparison":
            dependentCollections = ["filaments", "custom-swatches"]
        case "surfaces/preview", "surfaces/tile-preview":
            dependentCollections = ["filaments", "surface-profiles"]
        default: return nil
        }
        guard !pending.contains(where: { dependentCollections.contains($0.collection) && rejections[$0.id] == nil }) else {
            return nil
        }
        return PhonePreviewScope(studio: studioID, cursor: snapshot.cursor, copyID: previewCopyID)
    }

    func geometryPreview(_ resource: String, body: StudioFields, scope: PhonePreviewScope?, connection source: UUID,
                         method: PhonePreviewMethod = .post) async throws -> PhonePreview {
        func requireCurrent() throws {
            try Task.checkCancellation()
            guard source == connectionID, !opening, scope == previewScope(for: resource) else { throw StudioAPIError.studioChanged }
            if previewWaitsForFilamentSync(resource, body: body) {
                throw StudioAPIError.http(0, "Waiting for the selected filament changes to sync.")
            }
        }

        try requireCurrent()
        let content: Data?
        if method == .post {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            content = try encoder.encode(body)
        } else {
            content = nil
        }
        let key = scope.map {
            // A Studio restored from backup can reuse cursor numbers for different records.
            PhonePreviewKey(studio: $0.studio, cursor: $0.cursor, resource: resource,
                            request: Data($0.copyID.uuidString.utf8) + (content ?? Data(method.rawValue.utf8)))
        }

        guard online, let api else {
            guard let key, let cached = await previewCache.read(key) else {
                throw StudioAPIError.http(0, "Connect to Studio to prepare this preview.")
            }
            try requireCurrent()
            return PhonePreview(data: cached, response: nil)
        }

        do {
            let reply = try await api.transfer(resource, method: method.rawValue, body: content)
            try requireCurrent()
            guard !reply.data.isEmpty else { throw StudioAPIError.response }
            if let key { try? await previewCache.store(reply.data, for: key) }
            try requireCurrent()
            return PhonePreview(data: reply.data, response: reply.response)
        } catch {
            try requireCurrent()
            let status = (error as? StudioAPIError)?.status
            if (error is URLError || (status ?? 0) >= 500), let key, let cached = await previewCache.read(key) {
                try requireCurrent()
                return PhonePreview(data: cached, response: nil)
            }
            throw error
        }
    }

    func photoKey(for resource: String, revision: Int? = nil) -> PhonePhotoKey? {
        guard hasStudio else { return nil }
        return PhonePhotoKey(studio: studioID ?? legacyPhotoScope.uuidString, resource: resource, revision: revision)
    }

    func photo(for key: PhonePhotoKey, connection source: UUID) async throws -> Data? {
        func isCurrent() -> Bool {
            connectionID == source && photoKey(for: key.resource, revision: key.revision) == key
        }
        guard isCurrent() else { return nil }
        let cached = demo ? nil : photoCache.read(key)
        guard online, !opening, let api else { return cached }
        do {
            let revision = key.revision.map { [URLQueryItem(name: "version", value: String($0))] } ?? []
            let response = try await api.transfer(key.resource, query: revision)
            try Task.checkCancellation()
            guard isCurrent() else { return nil }
            guard response.response.mimeType?.lowercased() == "image/jpeg", PhonePhotoCache.accepts(response.data) else {
                throw StudioAPIError.response
            }
            if !demo, cached != response.data { try? photoCache.store(response.data, for: key) }
            return response.data
        } catch let error as StudioAPIError where error.status == 404 {
            guard isCurrent() else { return nil }
            photoCache.remove(key)
            throw error
        } catch {
            try Task.checkCancellation()
            guard isCurrent() else { return nil }
            let serverStatus = (error as? StudioAPIError)?.status
            if let cached, error is URLError || (serverStatus ?? 0) >= 500 { return cached }
            throw error
        }
    }

    func printHistory(for filament: Int) -> [StudioRecord]? {
        if let history = snapshot?.printHistory { return history[String(filament)] ?? [] }
        return separatelyLoadedPrints[filament]
    }

    func refreshPrintHistory(for filament: Int) async throws {
        guard online, !opening, snapshot?.printHistory == nil, let api else { return }
        let source = generation
        let request = UUID()
        printHistoryReads[filament] = request
        defer {
            if printHistoryReads[filament] == request { printHistoryReads[filament] = nil }
        }
        let entries: [StudioRecord] = try await api.read("filaments/\(filament)/prints")
        guard generation == source, printHistoryReads[filament] == request, online, !Task.isCancelled,
              snapshot?.printHistory == nil,
              snapshot?.collections["filaments"]?.contains(where: { $0.recordID == filament }) == true,
              separatelyLoadedPrints[filament] != entries else { return }
        separatelyLoadedPrints[filament] = entries
        persist()
    }

    func logPrint(for filament: Int, fields: StudioFields, operation: UUID? = nil,
                  connectionID original: UUID? = nil) async throws {
        let source = original ?? connectionID
        try await appendObservation("filaments/\(filament)/prints", retryResource: "filament-print/\(filament)",
                                    fields: fields, operation: operation, connectionID: source)
        await refreshAfterPrintEdit(for: filament, connectionID: source)
    }

    func logSurfaceResult(for code: String, fields: StudioFields, operation: UUID, connectionID source: UUID) async throws {
        try await appendObservation("surfaces/tiles/\(code)/results", retryResource: "surface-result/\(code)",
                                    fields: fields, operation: operation, connectionID: source)
    }

    private func appendObservation(_ resource: String, retryResource: String, fields: StudioFields, operation: UUID?,
                                   connectionID source: UUID) async throws {
        guard source == connectionID, !opening else { throw StudioAPIError.studioChanged }
        guard online, let api else { throw StudioAPIError.retry }
        let previouslySentTo = operation.flatMap { unconfirmedObservationStudios[$0] }
        guard previouslySentTo == nil || previouslySentTo == studioID else { throw StudioAPIError.studioChanged }
        var body = fields
        var target = resource
        let retrySafe = (retrySafeObservations || previouslySentTo != nil) && operation != nil && studioID != nil
        if retrySafe, let operation, let studioID {
            body["operation_id"] = .string(operation.uuidString)
            body["studio_id"] = .string(studioID)
            target = "sync/observations/" + retryResource
            // A later reconnection must never downgrade an already sent operation to a legacy POST.
            unconfirmedObservationStudios[operation] = studioID
        }
        do {
            let receipt: StudioFields = try await api.write(target, method: "POST", body: body)
            guard receipt["id"]?.int != nil else { throw StudioAPIError.response }
            if let operation { unconfirmedObservationStudios.removeValue(forKey: operation) }
        } catch StudioAPIError.studioChanged {
            throw StudioAPIError.studioChanged
        } catch let failure as StudioAPIError where retrySafe && failure.status == 404 {
            throw StudioObservationIssue.unconfirmed(retrySafe: false)
        } catch let failure as StudioAPIError where (400..<500).contains(failure.status ?? 0) {
            throw failure
        } catch {
            throw StudioObservationIssue.unconfirmed(retrySafe: retrySafe)
        }
    }

    func removePrint(_ printID: Int, from filament: Int) async throws {
        guard online, !opening, let api else { throw StudioAPIError.retry }
        let source = connectionID
        _ = try await api.transfer("filaments/\(filament)/prints/\(printID)", method: "DELETE")
        await refreshAfterPrintEdit(for: filament, connectionID: source)
    }

    private func refreshAfterPrintEdit(for filament: Int, connectionID source: UUID) async {
        guard connectionID == source else { return }
        if snapshot?.printHistory != nil {
            await refreshAfterWrite(connectionID: source)
        } else {
            try? await refreshPrintHistory(for: filament)
        }
    }

    func surfaceSamples(for profile: Int) -> [StudioFields]? { surfaceSampleHistory[profile] }

    func refreshSurfaceSamples(for profile: Int) async throws {
        guard online, !opening, let api else { return }
        let source = generation
        let request = UUID()
        surfaceSampleReads[profile] = request
        defer {
            if surfaceSampleReads[profile] == request { surfaceSampleReads[profile] = nil }
        }
        let samples: [StudioFields] = try await api.read("surfaces/profiles/\(profile)/samples")
        guard generation == source, surfaceSampleReads[profile] == request, online, !Task.isCancelled,
              snapshot?.collections["surface-profiles"]?.contains(where: { $0.recordID == profile }) == true,
              surfaceSampleHistory[profile] != samples else { return }
        surfaceSampleHistory[profile] = samples
        persist()
    }

    func restore(_ address: String) async {
        guard !address.isEmpty, !opening, !sending else { return }
        do {
            guard let candidate = try? StudioEndpoint(address), let saved = try loadCopy(for: candidate) else {
                _ = try await connect(address)
                return
            }
            let restored: StudioEndpoint
            do {
                restored = try selectTransport(for: candidate)
            } catch {
                // A previously verified copy is readable while Keychain or
                // the host is unavailable. It has no authenticated transport.
                endpoint = candidate
                apply(saved)
                throw error
            }
            if let expected = restored.pairing?.nearbyStudioID, saved.studioID != expected {
                _ = try await connect(restored, confirming: nil)
                return
            }
            endpoint = restored
            apply(saved)
            api = restored.makeAPI().pinned(to: studioID)
            await refresh(force: true)
        } catch where !Task.isCancelled { problem = error.localizedDescription }
        catch {}
    }

    @discardableResult
    func connect(_ address: String, confirming replacement: StudioReplacement? = nil) async throws -> String {
        try await connect(StudioEndpoint(address), confirming: replacement)
    }

    @discardableResult
    func connect(nearby grant: StudioNearbyGrant, confirming replacement: StudioReplacement? = nil) async throws -> String {
        try await connect(StudioEndpoint(nearby: grant), confirming: replacement)
    }

    private func connect(_ input: StudioEndpoint, confirming replacement: StudioReplacement?) async throws -> String {
        guard !opening, !sending else { throw StudioAPIError.retry }
        opening = true
        generation = UUID()
        reading = false
        defer {
            opening = false
            resumeNetworkIdleWaiters()
        }
        let selected = try selectTransport(for: input)
        let candidate = selected.makeAPI()
        let identity = try await selected.probe(using: candidate)
        try checkNearbyIdentity(identity, for: selected)
        let connection = candidate.pinned(to: identity.studioID)
        let addressCopy = try loadCopy(for: selected)
        let addressDrafts = selected.origin == endpoint?.origin ? pending : addressCopy?.pending ?? []
        let sameDemo = demo && selected.origin == endpoint?.origin && studioID == identity.studioID
        if !addressDrafts.allSatisfy({ (!identity.demo || sameDemo) && $0.studioID == identity.studioID }) {
            guard selected.origin.scheme == "https", !identity.demo,
                  let originalID = addressCopy?.studioID, let replacementID = identity.studioID,
                  originalID != replacementID, addressDrafts.allSatisfy({ $0.studioID == originalID }) else {
                throw StudioConnectionIssue.changedStudio
            }
            let verified = StudioReplacement(origin: selected.origin, originalStudioID: originalID,
                                             replacementStudioID: replacementID, pendingIDs: addressDrafts.map(\.id),
                                             nearbyDeviceID: selected.pairing?.nearbyDeviceID)
            guard let replacement else { throw verified }
            guard replacement == verified else { throw StudioConnectionIssue.changedStudio }
        } else if replacement != nil {
            throw StudioConnectionIssue.changedStudio
        }
        let next = try await Self.readSnapshot(connection, identity: identity.studioID)
        try Task.checkCancellation()
        let saved = try updatedCopy(next, identity: identity, at: selected, addressCopy: addressCopy)
        if let pairing = input.pairing { try pairingStore.write(input.origin, pairing) }
        if !identity.demo { try write(saved, for: selected) }
        endpoint = selected
        apply(saved)
        api = connection
        connectionID = UUID()
        confirmedFilamentIDs.removeAll()
        online = true
        demo = identity.demo
        retrySafeObservations = identity.retrySafeObservations
        conflict = nil
        conflictReason = nil
        problem = nil
        needsOriginalHost = false
        printerStatus = [:]
        detectedHostSlicer = nil
        await refreshAuxiliary(connection, request: generation, includeCatalog: true, checkSlicer: true)
        await sendPending()
        return selected.origin.absoluteString
    }

    func refresh(force: Bool = false) async {
        guard let api, let endpoint, !reading, !sending, !opening, !needsOriginalHost || force else { return }
        reading = true
        let request = generation
        let reconnecting = !online
        defer {
            if generation == request { reading = false }
            resumeNetworkIdleWaiters()
        }
        do {
            var updatedSnapshot = false
            var capturedAt: Date?
            if !online || studioID == nil {
                let identity = try await endpoint.probe(using: api)
                guard generation == request else { return }
                try checkNearbyIdentity(identity, for: endpoint)
                if let studioID, studioID != identity.studioID { throw StudioConnectionIssue.changedStudio }
                if hasStudio && identity.demo != demo { throw StudioConnectionIssue.changedStudio }
                let current = api.pinned(to: identity.studioID)
                let next = try await Self.readSnapshot(current, identity: identity.studioID)
                guard generation == request, !Task.isCancelled else { return }
                let saved = try updatedCopy(next, identity: identity, at: endpoint, addressCopy: currentCopy(),
                                            retainLegacyData: true)
                if !identity.demo { try write(saved, for: endpoint) }
                apply(saved)
                capturedAt = saved.capturedAt
                self.api = current
                demo = identity.demo
                retrySafeObservations = identity.retrySafeObservations
            } else if let studioID, let snapshot {
                let query = [URLQueryItem(name: "studio_id", value: studioID),
                             URLQueryItem(name: "after", value: String(snapshot.cursor))]
                let changes: StudioChanges
                do { changes = try await api.read("sync/changes", query: query) }
                catch let error as StudioAPIError where error.status == 404 { throw StudioConnectionIssue.changedStudio }
                guard changes.studioID == studioID else { throw StudioConnectionIssue.changedStudio }
                if force || changes.reset || changes.cursor != snapshot.cursor {
                    let next = try await Self.readSnapshot(api, identity: studioID)
                    guard generation == request else { return }
                    self.snapshot = next
                    updatedSnapshot = true
                }
            }
            guard generation == request, !Task.isCancelled else { return }
            online = true
            needsOriginalHost = false
            problem = nil
            lastUpdated = capturedAt ?? .now
            if updatedSnapshot { persist() }
            if let api = self.api {
                await refreshAuxiliary(api, request: request, includeCatalog: reconnecting, checkSlicer: force || reconnecting)
            }
            guard generation == request else { return }
            reading = false
            await sendPending()
        } catch where !Task.isCancelled {
            guard generation == request else { return }
            markUnavailable(error)
        } catch {}
    }

    func refreshAfterWrite(connectionID source: UUID) async {
        while connectionID == source && !Task.isCancelled && (reading || sending || opening) {
            await withCheckedContinuation { networkIdleWaiters.append($0) }
        }
        guard connectionID == source, !Task.isCancelled else { return }
        await refresh(force: true)
    }

    private func resumeNetworkIdleWaiters() {
        guard !reading, !sending, !opening else { return }
        let waiting = networkIdleWaiters
        networkIdleWaiters.removeAll()
        for continuation in waiting { continuation.resume() }
    }

    func save(collection: String, record: StudioRecord?, fields: StudioFields?, deleting: Bool = false) async throws {
        guard !opening, record?.flag("pending") != true else { throw StudioAPIError.retry }
        let method = deleting ? "DELETE" : record?.recordID == nil ? "POST" : "PUT"
        if let studioID {
            let change = StudioMutation(studioID: studioID, method: method, collection: collection,
                                        recordID: record?.recordID, baseVersion: record?.version,
                                        body: StudioMutation.content(fields))
            pending.append(change)
            if method == "PUT", let record {
                mutationBaselines[change.id] = Self.editableFields(record.fields, collection: collection, stored: true)
            }
            do { try writeCopy() }
            catch {
                pending.removeLast()
                mutationBaselines.removeValue(forKey: change.id)
                throw error
            }
            await sendPending()
            if let rejection = rejections[change.id] {
                try discardRejected(change.id)
                throw StudioAPIError.http(rejection.status, rejection.message)
            }
            if conflict?.id == change.id {
                throw StudioAPIError.http(409, conflictReason ?? "Open Studio to review the pending edit.")
            }
            return
        }
        guard online, let api else {
            if usesLegacyHost { throw StudioConnectionIssue.legacyEditRequiresConnection }
            throw StudioAPIError.retry
        }
        let source = connectionID
        let path = collection == "surface-profiles" ? "surfaces/profiles" : collection
        let resource = record?.recordID.map { "\(path)/\($0)" } ?? path
        if deleting {
            _ = try await api.transfer(resource, method: "DELETE", query: [URLQueryItem(name: "version", value: String(record?.version ?? 0))])
        } else {
            var body = fields ?? [:]
            if let version = record?.version {
                body[collection == "surface-profiles" ? "revision" : "version"] = .int(version)
            }
            let _: StudioRecord = try await api.write(resource, method: method, body: body)
        }
        await refreshAfterWrite(connectionID: source)
    }

    func resolveConflict(keepEdit: Bool) async throws {
        guard let conflict else { return }
        let original = pending
        let originalBaselines = mutationBaselines
        if keepEdit {
            guard let saved = snapshot?.collections[conflict.collection]?.first(where: { $0.recordID == conflict.recordID }),
                  let version = saved.version else { throw StudioAPIError.http(409, "The host no longer has this record.") }
            let latest = Self.editableFields(saved.fields, collection: conflict.collection)
            var body = conflict.body
            if conflict.method == "PUT" {
                guard let baseline = mutationBaselines[conflict.id], let draft = body else {
                    throw StudioAPIError.http(409, "This older draft lacks its original fields. It is still saved, but can’t be safely combined with the Studio version.")
                }
                body = Self.rebase(Self.editableFields(draft, collection: conflict.collection), from: baseline, onto: latest)
            }
            let next = StudioMutation(studioID: conflict.studioID, method: conflict.method, collection: conflict.collection,
                                      recordID: conflict.recordID, baseVersion: version, body: body)
            pending = pending.map { $0.id == conflict.id ? next : $0 }
            if next.method == "PUT" {
                mutationBaselines[next.id] = Self.editableFields(saved.fields, collection: conflict.collection, stored: true)
            }
        } else {
            pending.removeAll { $0.id == conflict.id }
        }
        mutationBaselines.removeValue(forKey: conflict.id)
        do { try writeCopy() }
        catch {
            pending = original
            mutationBaselines = originalBaselines
            throw error
        }
        self.conflict = nil
        conflictReason = nil
        await refresh(force: true)
    }

    private nonisolated static func editableFields(_ fields: StudioFields, collection: String,
                                                    stored: Bool = false) -> StudioFields {
        var values = StudioMutation.content(fields) ?? [:]
        if collection == "palettes", let members = values["members"]?.array {
            values["members"] = .array(members.map { member in
                guard let member = member.object else { return member }
                return .object(member.filter { ["spool_id", "role", "parts"].contains($0.key) })
            })
        }
        if collection == "preferences", stored && values["print_profile"] == nil {
            values["print_profile"] = .null
        }
        return values
    }

    private nonisolated static func rebase(_ draft: StudioFields, from baseline: StudioFields, onto latest: StudioFields,
                                           includeRemovedKeys: Bool = false) -> StudioFields {
        var merged = latest
        // Omitted top-level fields can carry server defaults. Within maps such as device loads,
        // a key removed from the original map represents an explicit slot clearance.
        let keys = includeRemovedKeys ? Set(draft.keys).union(baseline.keys) : Set(draft.keys)
        for key in keys {
            let original = baseline[key]
            let edited = draft[key]
            if equivalent(original, edited, key: key) { continue }
            if let previous = original?.object, let local = edited?.object, let remote = latest[key]?.object {
                merged[key] = .object(rebase(local, from: previous, onto: remote, includeRemovedKeys: true))
            } else if key == "members", let members = rebasePaletteMembers(edited, from: original, onto: latest[key]) {
                merged[key] = members
            } else {
                merged[key] = edited
            }
        }
        return merged
    }

    private nonisolated static func rebasePaletteMembers(_ draft: StudioValue?, from baseline: StudioValue?,
                                                        onto latest: StudioValue?) -> StudioValue? {
        guard let local = indexedPaletteMembers(draft), let previous = indexedPaletteMembers(baseline),
              let remote = indexedPaletteMembers(latest) else { return nil }
        // A property-only edit follows the current roster. An explicit membership or order edit
        // keeps the chosen roster, while retaining peer changes to other fields on shared members.
        let chosen = local.order == previous.order ? remote : local
        return .array(chosen.order.compactMap { id in
            if let original = previous.members[id], let edit = local.members[id], let saved = remote.members[id] {
                return .object(rebase(edit, from: original, onto: saved, includeRemovedKeys: true))
            }
            return chosen.members[id].map(StudioValue.object)
        })
    }

    private nonisolated static func indexedPaletteMembers(_ value: StudioValue?)
        -> (order: [Int], members: [Int: StudioFields])? {
        guard let rows = value?.array else { return nil }
        var order: [Int] = []
        var members: [Int: StudioFields] = [:]
        for row in rows {
            guard let fields = row.object, let id = fields["spool_id"]?.int, id > 0, members[id] == nil else { return nil }
            order.append(id)
            members[id] = fields
        }
        return (order, members)
    }

    private nonisolated static func equivalent(_ original: StudioValue?, _ edited: StudioValue?, key: String) -> Bool {
        switch (original, edited) {
        case (.string(let left)?, .string(let right)?) where key == "color":
            return left.lowercased() == right.lowercased()
        case (.int(let integer)?, .double(let decimal)?), (.double(let decimal)?, .int(let integer)?):
            return Int(exactly: decimal) == integer
        default:
            return original == edited
        }
    }

    func discardRejected(_ id: UUID) throws {
        guard let rejection = rejections.removeValue(forKey: id) else { return }
        let original = pending
        let baseline = mutationBaselines.removeValue(forKey: id)
        pending.removeAll { $0.id == id }
        do { try writeCopy() }
        catch {
            pending = original
            mutationBaselines[id] = baseline
            rejections[id] = rejection
            throw error
        }
    }

    func download(_ resource: String, body: StudioFields? = nil, fallback: String) async throws -> URL {
        guard online, !opening, let api else { throw StudioAPIError.retry }
        let source = connectionID
        let content = try body.map { try JSONEncoder().encode($0) }
        let file = try await api.transfer(resource, method: body == nil ? "GET" : "POST", body: content, timeout: 110)
        try Task.checkCancellation()
        guard source == connectionID, !opening else { throw StudioAPIError.studioChanged }
        return try exportURL(file.data, suggested: file.response.suggestedFilename ?? fallback, fallback: fallback)
    }

    func printQueue(printer: Int?, before: String?, connection source: UUID) async throws -> StudioPrintQueue {
        guard source == connectionID, online, !opening, let api else { throw StudioAPIError.retry }
        var query: [URLQueryItem] = []
        if let printer { query.append(URLQueryItem(name: "printer", value: String(printer))) }
        if let before { query.append(URLQueryItem(name: "before", value: before)) }
        let queue: StudioPrintQueue = try await api.read("print-queue", query: query)
        try Task.checkCancellation()
        guard source == connectionID, !opening else { throw StudioAPIError.studioChanged }
        return queue
    }

    func printQueueImage(_ resource: String, connection source: UUID) async throws -> Data? {
        guard source == connectionID, online, !opening, let api else { return nil }
        let result = try await api.transfer(resource)
        try Task.checkCancellation()
        guard source == connectionID, !opening, !result.data.isEmpty, result.data.count <= 12 * 1024 * 1024,
              let mime = result.response.mimeType, ["image/jpeg", "image/png"].contains(mime) else { return nil }
        return result.data
    }

    func openInHostSlicer(_ kind: StudioSlicerKind, fields: StudioFields, connectionID source: UUID) async throws -> String {
        guard source == connectionID, !opening, let api, api.origin == endpoint?.origin else {
            throw StudioConnectionIssue.changedStudio
        }
        guard hostSlicerName != nil else {
            throw StudioAPIError.http(0, "Opening a slicer requires a connected Studio host with a supported slicer.")
        }
        do {
            let reply: StudioFields = try await api.write("slicer", method: "POST", body: kind.hostFields(fields), timeout: 110)
            guard source == connectionID, !opening, let name = reply["name"]?.string, !name.isEmpty else {
                throw StudioAPIError.response
            }
            return name
        } catch let failure as StudioAPIError where (400..<500).contains(failure.status ?? 0) {
            throw failure
        } catch StudioAPIError.studioChanged {
            throw StudioAPIError.studioChanged
        } catch {
            throw StudioAPIError.http(0, "Studio could not confirm the slicer opened. Check the Studio host before trying again.")
        }
    }

    func backup() async throws -> URL {
        guard online, !opening, let api else { throw StudioAPIError.retry }
        let source = connectionID
        let file = try await api.transfer("backup", timeout: 110)
        try Task.checkCancellation()
        guard source == connectionID, !opening else { throw StudioAPIError.studioChanged }
        let title = "lab-studio-backup.sqlite3"
        return try exportURL(file.data, suggested: title, fallback: title)
    }

    private func exportURL(_ data: Data, suggested: String, fallback: String) throws -> URL {
        let name = (suggested as NSString).lastPathComponent
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        let url = folder.appending(path: ["", ".", ".."].contains(name) || name.utf8.count > 240 ? fallback : name)
        try data.write(to: url, options: .atomic)
        return url
    }

    private func refreshAuxiliary(_ api: StudioAPI, request: UUID, includeCatalog: Bool, checkSlicer: Bool) async {
        async let statuses: [String: StudioFields]? = try? api.read("printer-status")
        let paired = endpoint?.pairing != nil && !demo
        async let slicer: StudioFields? = (checkSlicer && paired) ? try? api.read("slicer") : nil
        if includeCatalog {
            if let result: StudioFields = try? await api.read("filament-catalog"), generation == request, !Task.isCancelled {
                applyCatalog(result)
            }
        }
        let reports = await statuses
        let detected = await slicer
        if generation == request, !Task.isCancelled {
            printerStatus = reports ?? [:]
            if checkSlicer {
                detectedHostSlicer = detected?["name"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            }
        }
    }

    private func applyCatalog(_ catalog: StudioFields) {
        self.catalog = catalog
        profiles = Dictionary((catalog["profiles"]?.array ?? []).compactMap { item in
            guard let row = item.object, let id = row["id"]?.string else { return nil }
            return (id, row)
        }, uniquingKeysWith: { first, _ in first })
    }

    private func sendPending() async {
        guard !reading, !sending, online, conflict == nil, let api, let studioID else { return }
        sending = true
        defer {
            sending = false
            resumeNetworkIdleWaiters()
        }
        while let next = pending.first(where: { $0.studioID == studioID && rejections[$0.id] == nil }) {
            let receipt: StudioMutationReceipt
            do {
                receipt = try await api.write("sync/mutations", method: "POST", body: next)
                guard receipt.operationID == next.id, receipt.studioID == studioID else { throw StudioAPIError.response }
            } catch StudioAPIError.http(let status, let reason) where [400, 404, 409, 422].contains(status) {
                if status == 409 {
                    do {
                        let remote = try await Self.readSnapshot(api, identity: studioID)
                        snapshot = remote
                        if let id = next.recordID, let latest = remote.collections[next.collection]?.first(where: { $0.recordID == id }),
                           let version = latest.version, version != next.baseVersion {
                            conflict = next
                            conflictReason = reason
                            persist()
                            return
                        }
                    } catch {
                        if !Task.isCancelled { markUnavailable(error) }
                        return
                    }
                }
                rejections[next.id] = Rejection(status: status, message: reason)
                persist()
                continue
            } catch {
                if !Task.isCancelled { markUnavailable(error) }
                return
            }
            do {
                let remote = try await Self.readSnapshot(api, identity: studioID)
                if next.collection == "filaments", next.method == "POST", let id = receipt.record?.recordID {
                    confirmedFilamentIDs[next.id.uuidString] = id
                }
                snapshot = remote
                pending.removeAll { $0.id == next.id }
                mutationBaselines.removeValue(forKey: next.id)
                persist()
            } catch {
                if !Task.isCancelled { markUnavailable(error) }
                return
            }
        }
    }

    private func markUnavailable(_ error: any Error) {
        online = false
        printerStatus = [:]
        if case StudioConnectionIssue.changedStudio = error { needsOriginalHost = true }
        if case StudioAPIError.studioChanged = error { needsOriginalHost = true }
        if endpoint?.pairing?.nearbyStudioID != nil, (error as? StudioAPIError)?.status == 401 {
            needsOriginalHost = true
        }
        problem = error.localizedDescription
    }

    private func checkNearbyIdentity(_ identity: StudioIdentity, for endpoint: StudioEndpoint) throws {
        guard let expected = endpoint.pairing?.nearbyStudioID else { return }
        guard !identity.demo, identity.studioID == expected else { throw StudioConnectionIssue.changedStudio }
    }

    private func selectTransport(for input: StudioEndpoint) throws -> StudioEndpoint {
        guard input.pairing == nil, input.origin.scheme == "https" else { return input }
        return try input.withSavedPairing(pairingStore.read(input.origin))
    }

    private nonisolated static func readSnapshot(_ api: StudioAPI, identity: String?) async throws -> StudioSnapshot {
        if let identity {
            let snapshot: StudioSnapshot = try await api.read("sync/snapshot")
            guard snapshot.studioID == identity else { throw StudioConnectionIssue.changedStudio }
            return snapshot
        }
        var collections: [String: [StudioRecord]] = [:]
        for resource in Self.collections { collections[resource] = try await api.read(resource) }
        do { collections["surface-profiles"] = try await api.read("surfaces/profiles") }
        catch let error as StudioAPIError where error.status == 404 { collections["surface-profiles"] = [] }
        async let swatch: StudioFields = api.read("swatch-style")
        async let stand: StudioFields = api.read("stand-style")
        return try await StudioSnapshot(studioID: "", cursor: 0, collections: collections, swatchStyle: swatch, standStyle: stand)
    }

    private func cacheURL(for endpoint: StudioEndpoint) -> URL {
        let hash = SHA256.hash(data: Data(endpoint.origin.absoluteString.utf8))
        let key = hash.map { String(format: "%02x", $0) }.joined()
        return cacheDirectory.appending(path: key + ".json")
    }

    private func aliasURL(for endpoint: StudioEndpoint) -> URL {
        cacheURL(for: endpoint).deletingPathExtension().appendingPathExtension("alias")
    }

    private func canonicalURL(for studioID: String) throws -> URL {
        guard let id = UUID(uuidString: studioID) else { throw StudioConnectionIssue.unexpectedService }
        return cacheDirectory.appending(path: "studio-" + id.uuidString.lowercased() + ".json")
    }

    private func readCache<Value: Decodable>(_ type: Value.Type, at url: URL) throws -> Value? {
        do { return try JSONDecoder().decode(type, from: Data(contentsOf: url)) }
        catch let error as CocoaError where [.fileReadNoSuchFile, .fileNoSuchFile].contains(error.code) { return nil }
    }

    private func canonicalCopy(for studioID: String) throws -> LocalCopy? {
        guard let copy = try readCache(LocalCopy.self, at: canonicalURL(for: studioID)) else { return nil }
        guard copy.studioID == studioID, copy.pending.allSatisfy({ $0.studioID == studioID }) else {
            throw StudioConnectionIssue.changedStudio
        }
        return copy
    }

    private func loadCopy(for endpoint: StudioEndpoint) throws -> LocalCopy? {
        guard endpoint.origin.scheme == "https" else { return nil }
        if let alias = try readCache(CacheAlias.self, at: aliasURL(for: endpoint)), let id = alias.studioID {
            guard let copy = try canonicalCopy(for: id) else { throw Self.missingCanonicalCopy }
            return copy
        }
        // Before an origin has a sidecar, its old cache can still point to a migrated Studio.
        let older = try readCache(LocalCopy.self, at: cacheURL(for: endpoint))
        if let id = older?.studioID {
            if let canonical = try canonicalCopy(for: id) { return canonical }
            try requireUnmigrated(id, among: cacheFiles())
        }
        return older
    }

    private nonisolated static var missingCanonicalCopy: StudioAPIError {
        .http(0, "The saved Studio copy is missing. Open another Studio or recover the saved copy before reconnecting.")
    }

    private func cacheFiles() -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: cacheDirectory, includingPropertiesForKeys: nil)) ?? []
    }

    private func requireUnmigrated(_ studioID: String, among files: [URL]) throws {
        // An alias means this Studio was already migrated. Reimporting old queues would revive
        // drafts that a client may already have replayed, discarded or replaced.
        for file in files where file.pathExtension == "alias" {
            if (try? readCache(CacheAlias.self, at: file))?.studioID == studioID { throw Self.missingCanonicalCopy }
        }
    }

    private func migrationSources(for studioID: String) throws -> [LocalCopy] {
        let files = cacheFiles()
        try requireUnmigrated(studioID, among: files)
        return files.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { file in
            let name = file.deletingPathExtension().lastPathComponent
            guard file.pathExtension == "json", name.utf8.count == 64, name.allSatisfy(\.isHexDigit),
                  let older = try? readCache(LocalCopy.self, at: file), older.studioID == studioID else { return nil }
            return older
        }
    }

    private func updatedCopy(_ next: StudioSnapshot, identity: StudioIdentity, at endpoint: StudioEndpoint,
                             addressCopy: LocalCopy?, retainLegacyData: Bool = false) throws -> LocalCopy {
        var sources: [LocalCopy] = []
        if identity.demo {
            if demo, self.endpoint?.origin == endpoint.origin, self.studioID == identity.studioID,
               let liveDemo = currentCopy() { sources = [liveDemo] }
        } else if let studioID = identity.studioID {
            if let canonical = try canonicalCopy(for: studioID) {
                sources = [canonical]
            } else {
                if self.studioID == studioID, !demo, let active = currentCopy() { sources.append(active) }
                if addressCopy?.studioID == studioID, let addressCopy { sources.append(addressCopy) }
                sources += try migrationSources(for: studioID)
            }
        } else if retainLegacyData, addressCopy?.studioID == nil, let addressCopy {
            sources = [addressCopy]
        }

        var queue: [StudioMutation] = []
        var operations: [UUID: StudioMutation] = [:]
        var baselines: [UUID: StudioFields] = [:]
        var rejected: [UUID: Rejection] = [:]
        var samples: [Int: [StudioFields]] = [:]
        for source in sources {
            for draft in source.pending {
                guard draft.studioID == identity.studioID,
                      operations[draft.id].map({ $0 == draft }) ?? true else { throw StudioConnectionIssue.changedStudio }
                if operations.updateValue(draft, forKey: draft.id) == nil { queue.append(draft) }
                if let values = source.mutationBaselines?[draft.id] {
                    guard baselines[draft.id].map({ $0 == values }) ?? true else { throw StudioConnectionIssue.changedStudio }
                    baselines[draft.id] = values
                }
                if let failure = source.rejections?[draft.id] {
                    guard rejected[draft.id].map({ $0 == failure }) ?? true else { throw StudioConnectionIssue.changedStudio }
                    rejected[draft.id] = failure
                }
            }
            samples.merge(source.surfaceSamples ?? [:]) { preferred, _ in preferred }
        }
        let filamentIDs = Set(next.collections["filaments", default: []].compactMap(\.recordID))
        let localPrints = next.printHistory == nil ? sources.first?.separatelyLoadedPrints?.filter { filamentIDs.contains($0.key) } : nil
        let legacyScope = retainLegacyData ? sources.first?.legacyPhotoScope ?? UUID() : UUID()
        let matchingCopy = sources.first { $0.snapshot == next }?.previewCopyID
        return LocalCopy(snapshot: next, pending: queue, mutationBaselines: baselines, rejections: rejected, capturedAt: .now,
                         separatelyLoadedPrints: localPrints, surfaceSamples: samples,
                         legacyPhotoScope: identity.studioID == nil ? legacyScope : nil, previewCopyID: matchingCopy ?? UUID())
    }

    private func apply(_ saved: LocalCopy) {
        snapshot = saved.snapshot
        previewCopyID = saved.previewCopyID ?? UUID()
        pending = saved.pending
        mutationBaselines = saved.mutationBaselines ?? [:]
        rejections = saved.rejections ?? [:]
        lastUpdated = saved.capturedAt
        separatelyLoadedPrints = saved.separatelyLoadedPrints ?? [:]
        surfaceSampleHistory = saved.surfaceSamples ?? [:]
        legacyPhotoScope = saved.legacyPhotoScope ?? UUID()
    }

    private func currentCopy() -> LocalCopy? {
        guard let snapshot else { return nil }
        return LocalCopy(snapshot: snapshot, pending: pending, mutationBaselines: mutationBaselines.isEmpty ? nil : mutationBaselines,
                         rejections: rejections, capturedAt: lastUpdated,
                         separatelyLoadedPrints: separatelyLoadedPrints.isEmpty ? nil : separatelyLoadedPrints,
                         surfaceSamples: surfaceSampleHistory.isEmpty ? nil : surfaceSampleHistory,
                         legacyPhotoScope: studioID == nil ? legacyPhotoScope : nil, previewCopyID: previewCopyID)
    }

    private func write(_ copy: LocalCopy, for endpoint: StudioEndpoint) throws {
        guard endpoint.origin.scheme == "https" else { return }
        try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
        let destination = try copy.studioID.map { try canonicalURL(for: $0) } ?? cacheURL(for: endpoint)
        try JSONEncoder().encode(copy).write(to: destination, options: .atomic)
        let alias = aliasURL(for: endpoint)
        if (try? readCache(CacheAlias.self, at: alias))?.studioID != copy.studioID {
            try JSONEncoder().encode(CacheAlias(studioID: copy.studioID)).write(to: alias, options: .atomic)
        }
    }

    private func writeCopy() throws {
        guard !demo, let copy = currentCopy(), let endpoint else { return }
        try write(copy, for: endpoint)
    }

    private func persist() { try? writeCopy() }
}
