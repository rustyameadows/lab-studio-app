import Foundation
import Observation
import Synchronization

@main
struct PhonePairingSmoke {
    private struct Fixture: Decodable {
        let origin: String
        let pairing: String
        let wrongFingerprint: String
        let wrongToken: String
        let studioID: String
    }

    private final class TestPairings: Sendable {
        private let storage = Mutex<[URL: StudioPeerPairing]>([:])
        var store: StudioPairingStore {
            StudioPairingStore(read: { origin in self.storage.withLock { $0[origin] } },
                               write: { origin, pairing in self.storage.withLock { $0[origin] = pairing } })
        }
    }

    @MainActor static func main() async throws {
        guard let request = readLine() else { throw StudioConnectionIssue.address }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(request.utf8))
        let endpoint = try StudioEndpoint(fixture.pairing)
        precondition(endpoint.origin.host == "127.0.0.1" && endpoint.origin.absoluteString == fixture.origin)
        try await expectTransportFailure(fixture.origin)
        try await expectTransportFailure(fixture.wrongFingerprint)
        do {
            _ = try await StudioEndpoint(fixture.wrongToken).probe()
            throw StudioConnectionIssue.unexpectedService
        } catch let error as StudioAPIError where error.status == 401 {}

        let cache = URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: cache) }
        let vault = TestPairings()
        let app = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        let address = try await app.connect(fixture.pairing)
        precondition(address == fixture.origin && address != fixture.pairing)
        precondition(app.online && !app.demo && app.studioID == fixture.studioID)
        precondition(app.records("filaments").count == 12)
        let savedPairing = try vault.store.read(endpoint.origin)
        precondition(savedPairing == endpoint.pairing)

        do {
            try await app.save(collection: "filaments", record: nil, fields: ["name": .string("Invalid now")])
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 400 {
            precondition(!error.localizedDescription.isEmpty && app.pending.isEmpty && app.rejectedEdits.isEmpty)
        }

        try checkpoint("DISCONNECT")
        await app.refresh(force: true)
        precondition(!app.online)
        try await app.save(collection: "filaments", record: nil, fields: ["name": .string("Invalid offline")])
        try await app.save(collection: "filaments", record: nil,
                           fields: ["name": .string("Paired phone test"), "material": .string("PLA"), "color": .string("#a8bda2")])
        precondition(app.pending.count == 2)
        let reopened = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await reopened.restore(address)
        precondition(reopened.hasStudio && !reopened.online && reopened.pending.count == 2)

        try checkpoint("RECONNECT")
        await reopened.refresh(force: true)
        precondition(reopened.online && reopened.studioID == fixture.studioID)
        precondition(reopened.rejectedEdits.count == 1 && reopened.pending.count == 1)
        precondition(!reopened.records("filaments").contains { $0.title == "Invalid offline" })
        precondition(reopened.records("filaments").contains { $0.title == "Paired phone test" })
        let restored = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await restored.restore(address)
        precondition(restored.online && restored.rejectedEdits.map(\.id) == reopened.rejectedEdits.map(\.id))
        let rejected = try require(restored.rejectedEdits.first)
        try restored.discardRejected(rejected.id)
        precondition(restored.pending.isEmpty)

        let original = try require(restored.records("filaments").first { $0.title == "Paired phone test" })
        let id = try require(original.recordID)
        let api = try require(restored.api)
        var hostEdit = original.fields
        hostEdit["grams"] = .int(250)
        let _: StudioRecord = try await api.write("filaments/\(id)", method: "PUT", body: hostEdit)
        var phoneEdit = original.fields
        phoneEdit["grams"] = .int(375)
        do {
            try await restored.save(collection: "filaments", record: original, fields: phoneEdit)
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 409 {
            precondition(restored.conflict != nil && restored.rejectedEdits.isEmpty)
        }
        try await restored.resolveConflict(keepEdit: true)
        precondition(restored.pending.isEmpty)
        precondition(restored.records("filaments").first { $0.recordID == id }?.fields["grams"]?.int == 375)
        try await checkPrintHistory(filament: id, writer: restored, address: address, cache: cache, vault: vault)
        try await checkLegacyUpgrade(address: address, studioID: fixture.studioID, cache: cache, vault: vault)
        print("iPhone transport passed pairing, offline replay, print history updates, conflict resolution, and legacy upgrade.")
    }

    @MainActor private static func checkPrintHistory(filament: Int, writer: PhoneStudio, address: String,
                                                     cache: URL, vault: TestPairings) async throws {
        let observer = PhoneStudio(cacheDirectory: cache.appending(path: "observer"), pairingStore: vault.store)
        await observer.restore(address)
        let changed = Mutex(false)
        let initial = withObservationTracking {
            observer.printHistory(for: filament)
        } onChange: {
            changed.withLock { $0 = true }
        }
        precondition(initial == [], "An empty authoritative history is already loaded.")

        try await writer.logPrint(for: filament, fields: ["name": .string("Print on second client"),
                                                         "printed_on": .string("2026-12-05")])
        await observer.refresh()
        precondition(changed.withLock { $0 }, "An open detail view must observe snapshot updates.")
        let entry = try require(observer.printHistory(for: filament)?.first)
        precondition(entry.title == "Print on second client")

        try await observer.removePrint(try require(entry.recordID), from: filament)
        await writer.refresh()
        precondition(observer.printHistory(for: filament) == [] && writer.printHistory(for: filament) == [])
    }

    @MainActor private static func checkLegacyUpgrade(address: String, studioID: String, cache: URL,
                                                       vault: TestPairings) async throws {
        try checkpoint("LEGACY_HOST")
        let protected = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await protected.restore(address)
        precondition(protected.studioID == studioID && !protected.online && protected.problem != nil)
        precondition(protected.records("filaments").contains { $0.title == "Paired phone test" })

        let legacyCache = cache.appending(path: "legacy", directoryHint: .isDirectory)
        let legacy = PhoneStudio(cacheDirectory: legacyCache, pairingStore: vault.store)
        _ = try await legacy.connect(address)
        precondition(legacy.online && legacy.usesLegacyHost)
        let filament = try require(legacy.records("filaments").first?.recordID)
        precondition(legacy.printHistory(for: filament) == nil)
        try await legacy.logPrint(for: filament, fields: ["name": .string("Legacy cached print"),
                                                         "printed_on": .string("2026-12-05")])
        let history = try require(legacy.printHistory(for: filament))
        precondition(history.contains { $0.title == "Legacy cached print" })
        try await legacy.save(collection: "parts", record: nil, fields: ["name": .string("Legacy host test")])
        let part = try require(legacy.records("parts").first { $0.title == "Legacy host test" })
        let lastRead = try require(legacy.lastUpdated)

        try checkpoint("DISCONNECT")
        let offline = PhoneStudio(cacheDirectory: legacyCache, pairingStore: vault.store)
        await offline.restore(address)
        precondition(offline.hasStudio && offline.usesLegacyHost && !offline.online)
        precondition(offline.lastUpdated == lastRead && offline.pending.isEmpty)
        precondition(offline.records("parts").contains(part))
        precondition(offline.printHistory(for: filament) == history)
        do {
            try await offline.save(collection: "parts", record: nil, fields: ["name": .string("Requires upgrade")])
            throw StudioAPIError.response
        } catch StudioConnectionIssue.legacyEditRequiresConnection {
            precondition(offline.pending.isEmpty)
        }

        try checkpoint("UPGRADED_HOST")
        await offline.refresh(force: true)
        precondition(offline.online && !offline.usesLegacyHost && offline.studioID == studioID)
        precondition(offline.records("parts").contains(part))
        precondition(offline.printHistory(for: filament) == history)
        precondition(offline.pending.isEmpty)
        try await checkRefreshAfterWrite(offline)
    }

    @MainActor private static func checkRefreshAfterWrite(_ studio: PhoneStudio) async throws {
        try checkpoint("HOLD_SNAPSHOT")
        let api = try require(studio.api)
        let existing = Task { await studio.refresh(force: true) }
        let _: StudioFields = try await api.read("fixture/snapshot-held")
        let _: StudioRecord = try await api.write("parts", method: "POST",
                                                  body: ["name": StudioValue.string("Refresh after write")])
        var finished = false
        let followup = Task {
            await studio.refreshAfterWrite(connectionID: studio.connectionID)
            finished = true
        }
        try await Task.sleep(for: .milliseconds(75))
        precondition(!finished, "The write refresh must wait while an earlier snapshot is in flight.")
        let _: StudioFields = try await api.write("fixture/snapshot-release", method: "POST", body: StudioFields())
        await existing.value
        await followup.value
        precondition(studio.records("parts").contains { $0.title == "Refresh after write" })
    }

    private static func expectTransportFailure(_ value: String) async throws {
        do {
            _ = try await StudioEndpoint(value).probe()
            throw StudioConnectionIssue.unexpectedService
        } catch is URLError {}
    }

    private static func require<T>(_ value: T?) throws -> T {
        guard let value else { throw StudioAPIError.response }
        return value
    }

    private static func checkpoint(_ label: String) throws {
        FileHandle.standardOutput.write(Data((label + "\n").utf8))
        guard readLine() == "OK" else { throw StudioAPIError.response }
    }
}
