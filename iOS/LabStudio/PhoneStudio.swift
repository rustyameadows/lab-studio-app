import CryptoKit
import Foundation
import Observation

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
    }

    private struct Rejection: Codable {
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
    private let pairingStore: StudioPairingStore
    private var endpoint: StudioEndpoint?
    private var snapshot: StudioSnapshot?
    private var legacyPhotoScope = UUID()
    private var separatelyLoadedPrints: [Int: [StudioRecord]] = [:]
    private var surfaceSampleHistory: [Int: [StudioFields]] = [:]
    @ObservationIgnored private var printHistoryReads: [Int: UUID] = [:]
    @ObservationIgnored private var surfaceSampleReads: [Int: UUID] = [:]
    private var profiles: [String: StudioFields] = [:]
    private var detectedHostSlicer: String?
    private var reading = false
    private var sending = false
    private var needsOriginalHost = false
    private var generation = UUID()
    private var mutationBaselines: [UUID: StudioFields] = [:]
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

    func profile(_ id: String) -> StudioFields? { profiles[id] }

    func profileData(_ id: String) -> Data? {
        guard let profile = profiles[id] else { return nil }
        return try? JSONEncoder().encode(profile)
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

    func logPrint(for filament: Int, fields: StudioFields) async throws {
        guard online, !opening, let api else { throw StudioAPIError.retry }
        let source = connectionID
        let _: StudioRecord = try await api.write("filaments/\(filament)/prints", method: "POST", body: fields)
        await refreshAfterPrintEdit(for: filament, connectionID: source)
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
        guard !address.isEmpty else { return }
        if let candidate = try? StudioEndpoint(address), let saved = loadCopy(for: candidate) {
            endpoint = candidate
            snapshot = saved.snapshot
            pending = saved.pending
            mutationBaselines = saved.mutationBaselines ?? [:]
            rejections = saved.rejections ?? [:]
            lastUpdated = saved.capturedAt
            separatelyLoadedPrints = saved.separatelyLoadedPrints ?? [:]
            surfaceSampleHistory = saved.surfaceSamples ?? [:]
            legacyPhotoScope = saved.legacyPhotoScope ?? UUID()
            do {
                let restored = try selectTransport(for: candidate)
                endpoint = restored
                api = restored.makeAPI().pinned(to: studioID)
                await refresh(force: true)
            } catch {
                if !Task.isCancelled { problem = error.localizedDescription }
            }
            return
        }
        do {
            _ = try await connect(address)
        }
        catch where !Task.isCancelled { problem = error.localizedDescription }
        catch {}
    }

    @discardableResult
    func connect(_ address: String) async throws -> String {
        guard !opening, !sending else { throw StudioAPIError.retry }
        opening = true
        generation = UUID()
        reading = false
        defer {
            opening = false
            resumeNetworkIdleWaiters()
        }
        let input = try StudioEndpoint(address)
        let selected = try selectTransport(for: input)
        let unpinned = selected.makeAPI()
        let identity = try await selected.probe(using: unpinned)
        let connection = unpinned.pinned(to: identity.studioID)
        let retainedConnection = selected.origin == endpoint?.origin
        let cached = retainedConnection ? nil : loadCopy(for: selected)
        let saved = retainedConnection ? pending : cached?.pending ?? []
        let savedBaselines = retainedConnection ? mutationBaselines : cached?.mutationBaselines ?? [:]
        let savedRejections = retainedConnection ? rejections : cached?.rejections ?? [:]
        guard saved.allSatisfy({ $0.studioID == identity.studioID }) else {
            throw StudioConnectionIssue.changedStudio
        }
        let next = try await Self.readSnapshot(connection, identity: identity.studioID)
        try Task.checkCancellation()
        if let pairing = input.pairing { try pairingStore.write(input.origin, pairing) }
        if identity.studioID == nil || identity.studioID != studioID {
            surfaceSampleHistory = cached?.snapshot.studioID == identity.studioID ? cached?.surfaceSamples ?? [:] : [:]
        }
        endpoint = selected
        snapshot = next
        separatelyLoadedPrints = [:]
        legacyPhotoScope = UUID()
        api = connection
        connectionID = UUID()
        online = true
        demo = identity.demo
        pending = saved
        mutationBaselines = savedBaselines
        rejections = savedRejections
        conflict = nil
        conflictReason = nil
        problem = nil
        needsOriginalHost = false
        lastUpdated = .now
        printerStatus = [:]
        detectedHostSlicer = nil
        persist()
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
            if !online || studioID == nil {
                let identity = try await endpoint.probe(using: api)
                guard generation == request else { return }
                if let studioID, studioID != identity.studioID { throw StudioConnectionIssue.changedStudio }
                if hasStudio && identity.demo != demo { throw StudioConnectionIssue.changedStudio }
                let current = api.pinned(to: identity.studioID)
                let next = try await Self.readSnapshot(current, identity: identity.studioID)
                guard generation == request, !Task.isCancelled else { return }
                self.api = current
                snapshot = next
                let filamentIDs = Set(next.collections["filaments", default: []].compactMap(\.recordID))
                separatelyLoadedPrints = next.printHistory == nil ? separatelyLoadedPrints.filter { filamentIDs.contains($0.key) } : [:]
                demo = identity.demo
                updatedSnapshot = true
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
            lastUpdated = .now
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
            } else {
                merged[key] = edited
            }
        }
        return merged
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
            do {
                let receipt: StudioMutationReceipt = try await api.write("sync/mutations", method: "POST", body: next)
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
        problem = error.localizedDescription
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

    private func loadCopy(for endpoint: StudioEndpoint) -> LocalCopy? {
        guard let data = try? Data(contentsOf: cacheURL(for: endpoint)) else { return nil }
        return try? JSONDecoder().decode(LocalCopy.self, from: data)
    }

    private func writeCopy() throws {
        guard !demo, let snapshot, let endpoint, endpoint.origin.scheme == "https" else { return }
        try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
        let bytes = try JSONEncoder().encode(LocalCopy(snapshot: snapshot, pending: pending,
                                                       mutationBaselines: mutationBaselines.isEmpty ? nil : mutationBaselines,
                                                       rejections: rejections, capturedAt: lastUpdated,
                                                       separatelyLoadedPrints: separatelyLoadedPrints.isEmpty ? nil : separatelyLoadedPrints,
                                                       surfaceSamples: surfaceSampleHistory.isEmpty ? nil : surfaceSampleHistory,
                                                       legacyPhotoScope: snapshot.studioID.isEmpty ? legacyPhotoScope : nil))
        try bytes.write(to: cacheURL(for: endpoint), options: .atomic)
    }

    private func persist() { try? writeCopy() }
}
