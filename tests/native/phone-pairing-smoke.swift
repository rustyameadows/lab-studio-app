import CoreGraphics
import CryptoKit
import Foundation
import ImageIO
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
        let secondaryPairing: String
        let foreignPairing: String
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
        try await verifyPrinterRefresh(app, endpoint: endpoint)

        let jpeg = try photoFixture()
        let photo = try await loadLabelPhoto(jpeg, from: app)
        let sample = try await loadSurfaceSample(jpeg, from: app, address: address, cache: cache, vault: vault)
        try checkPhotoBudget(jpeg, under: cache)

        do {
            try await app.save(collection: "filaments", record: nil, fields: ["name": .string("Invalid now")])
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 400 {
            precondition(!error.localizedDescription.isEmpty && app.pending.isEmpty && app.rejectedEdits.isEmpty)
        }

        await app.refresh(force: true)
        let model = try await prepareOfflinePreview(app)
        try checkpoint("DISCONNECT")
        await app.refresh(force: true)
        precondition(!app.online)
        try await checkOfflinePreview(model, address: address, cache: cache, vault: vault)
        try await app.save(collection: "filaments", record: nil, fields: ["name": .string("Invalid offline")])
        precondition(app.previewScope(for: "previews/swatch") == nil)
        try await app.save(collection: "filaments", record: nil,
                           fields: ["name": .string("Paired phone test"), "material": .string("PLA"), "color": .string("#a8bda2"),
                                    "profile_id": .string("")])
        precondition(app.pending.count == 2)
        let reopened = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await reopened.restore(address)
        precondition(reopened.hasStudio && !reopened.online && reopened.pending.count == 2)
        let offlinePhoto = try await reopened.photo(for: photo, connection: reopened.connectionID)
        precondition(offlinePhoto == jpeg)
        let unviewedRevision = PhonePhotoKey(studio: photo.studio, resource: photo.resource,
                                            revision: photo.revision.map { $0 + 1 })
        let expiredPhoto = try await reopened.photo(for: unviewedRevision, connection: reopened.connectionID)
        precondition(expiredPhoto == nil, "A cached image must not stand in for a new label revision.")
        let otherStudio = PhonePhotoKey(studio: UUID().uuidString, resource: photo.resource, revision: photo.revision)
        let foreignPhoto = try await reopened.photo(for: otherStudio, connection: reopened.connectionID)
        precondition(foreignPhoto == nil)
        precondition(reopened.surfaceSamples(for: sample.profile) == sample.history)
        let offlineSamplePhoto = try await reopened.photo(for: sample.photo, connection: reopened.connectionID)
        precondition(offlineSamplePhoto == jpeg)

        try checkpoint("RECONNECT")
        await reopened.refresh(force: true)
        precondition(reopened.online && reopened.studioID == fixture.studioID)
        precondition(reopened.rejectedEdits.count == 1 && reopened.pending.count == 1)
        precondition(reopened.previewScope(for: "previews/swatch") != model.scope)
        precondition(!reopened.records("filaments").contains { $0.title == "Invalid offline" })
        precondition(reopened.records("filaments").contains { $0.title == "Paired phone test" })
        let restored = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await restored.restore(address)
        precondition(restored.online && restored.rejectedEdits.map(\.id) == reopened.rejectedEdits.map(\.id))
        let rejected = try require(restored.rejectedEdits.first)
        try restored.discardRejected(rejected.id)
        precondition(restored.pending.isEmpty)

        let original = try require(restored.records("filaments").first { $0.title == "Paired phone test" })
        precondition(original.fields["profile_id"] == .string(""))
        let id = try require(original.recordID)
        let api = try require(restored.api)
        var hostEdit = original.fields
        hostEdit["grams"] = .int(250)
        hostEdit["color"] = .string("#CC1122")
        let _: StudioRecord = try await api.write("filaments/\(id)", method: "PUT", body: hostEdit)
        var phoneEdit = original.fields
        phoneEdit["grams"] = .int(375)
        phoneEdit["color"] = .string(original.text("color").uppercased())
        do {
            try await restored.save(collection: "filaments", record: original, fields: phoneEdit)
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 409 {
            precondition(restored.conflict != nil && restored.rejectedEdits.isEmpty)
        }
        try await restored.resolveConflict(keepEdit: true)
        precondition(restored.pending.isEmpty)
        let rebased = try require(restored.records("filaments").first { $0.recordID == id })
        precondition(rebased.fields["grams"]?.int == 375 && rebased.text("color") == "#CC1122")
        try await checkOfflineRebase(writer: restored, address: address, cache: cache, vault: vault)
        try await checkPaletteRosterRebase(restored)
        try await checkPaletteArtifactVersions(restored)
        try await checkPrintHistory(filament: id, writer: restored, address: address, cache: cache, vault: vault, photo: jpeg)
        try await checkObservationRetry(studio: restored, filament: id, profile: sample.profile,
                                        tile: try require(sample.history.first?["code"]?.string))
        try await checkLegacyUpgrade(address: address, studioID: fixture.studioID, cache: cache, vault: vault, photo: jpeg)
        try await checkLongExport(restored)
        try await checkPendingSwatchArtifacts(restored)
        try await checkReviewedSwatchArtifacts(restored)
        try await checkReplacementRecovery(fixture, cache: cache, vault: vault)
        try await checkAddressChange(fixture, cache: cache, vault: vault)
        print("iPhone transport passed pairing, scoped printer refresh, offline photos, samples and meshes, replay, print history and Print Queue, result retries, conflict recovery, legacy upgrade, slow export, pending swatch exports, replacement recovery, and Studio address changes.")
    }

    @MainActor private static func checkPaletteArtifactVersions(_ studio: PhoneStudio) async throws {
        let api = try require(studio.api)
        let palette = try require(studio.records("palettes").first)
        let paletteID = try require(palette.recordID)
        let revision = try require(palette.version)
        let members = try require(palette.fields["members"]?.array).compactMap { $0.object?["spool_id"]?.int }
        let first = try require(members.first)
        let filament = try require(studio.records("filaments").first { $0.recordID == first })
        let before = members.compactMap { id in studio.records("filaments").first { $0.recordID == id }?.version }
        precondition(before.count == members.count && members.count >= 2)
        var fields: StudioFields = ["palette_id": .int(paletteID), "version": .int(revision), "layout": .string("chip"),
                                    "filament_versions": .array(before.map(StudioValue.int))]
        let color = filament.text("color") == "#139adc" ? "#b01366" : "#139adc"
        var editedFilament = filament.fields
        editedFilament["color"] = .string(color)
        let changed: StudioRecord = try await api.write("filaments/\(first)", method: "PUT", body: editedFilament)
        do {
            _ = try await api.transfer("exports/palette", method: "POST", body: JSONEncoder().encode(fields))
            throw StudioAPIError.response
        } catch let failure as StudioAPIError where failure.status == 409 {
            precondition(failure.localizedDescription.contains("A palette filament changed."))
        }
        await studio.refresh(force: true)
        let after = members.compactMap { id in studio.records("filaments").first { $0.recordID == id }?.version }
        precondition(after.first == changed.version && after.count == before.count && after != before)
        fields["filament_versions"] = .array(after.map(StudioValue.int))
        let export = try await api.transfer("exports/palette", method: "POST", body: JSONEncoder().encode(fields))
        precondition(export.response.mimeType == "model/3mf" && export.data.starts(with: [0x50, 0x4b]))
    }

    private struct CachedMesh {
        let recipe: StudioFields
        let scope: PhonePreviewScope
        let data: Data
    }

    @MainActor private static func prepareOfflinePreview(_ studio: PhoneStudio) async throws -> CachedMesh {
        let filament = try require(studio.records("filaments").first?.recordID)
        let scope = try require(studio.previewScope(for: "previews/swatch"))
        var fields: StudioFields = ["filament_id": .int(filament)]
        fields["house_version"] = studio.swatchStyle["version"]
        let preview = try await studio.geometryPreview("previews/swatch", body: fields, scope: scope, connection: studio.connectionID)
        precondition(preview.response?.statusCode == 200 && preview.data.count > 84)
        return CachedMesh(recipe: fields, scope: scope, data: preview.data)
    }

    @MainActor private static func checkOfflinePreview(_ model: CachedMesh, address: String, cache: URL,
                                                      vault: TestPairings) async throws {
        let offline = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await offline.restore(address)
        precondition(!offline.online && offline.hasStudio && offline.previewScope(for: "previews/swatch") == model.scope)
        let preview = try await offline.geometryPreview("previews/swatch", body: model.recipe,
                                                       scope: model.scope, connection: offline.connectionID)
        precondition(preview.response == nil && preview.data == model.data)
        var different = model.recipe
        different["filament_id"] = .int(0)
        do {
            _ = try await offline.geometryPreview("previews/swatch", body: different,
                                                  scope: model.scope, connection: offline.connectionID)
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 0 {}
        let otherStudio = PhonePreviewScope(studio: UUID().uuidString, cursor: model.scope.cursor, copyID: model.scope.copyID)
        do {
            _ = try await offline.geometryPreview("previews/swatch", body: model.recipe,
                                                  scope: otherStudio, connection: offline.connectionID)
            throw StudioAPIError.response
        } catch StudioAPIError.studioChanged {}
    }

    @MainActor private static func verifyPrinterRefresh(_ studio: PhoneStudio, endpoint: StudioEndpoint) async throws {
        let target = try require(StudioPrinterRefreshTarget(origin: endpoint.origin, studioID: studio.studioID))
        let pairing = try require(endpoint.pairing)
        let readOnly = StudioPrinterRefreshTarget.readOnlyPairing(from: pairing)
        precondition(readOnly.fingerprint == pairing.fingerprint && readOnly.token != pairing.token)
        let api = StudioAPI(origin: endpoint.origin, pairing: readOnly)
        let reports = try await target.read(using: api)
        let printer = try require(studio.records("devices").first)
        let status = try require(reports.reports[printer.id])
        precondition(Set(status.keys).isSubset(of: ["connection", "seen_at", "report"]))
        precondition(Set(status["report"]?.object?.keys.map { $0 } ?? []).isSubset(of: ["state", "progress"]))

        let oldDate = Date.now.addingTimeInterval(-1_000)
        let capture = Date.now
        let saved = StudioWidgetSnapshot(observedAt: oldDate, filamentCount: 12, swatchedCount: 4, deviceCount: 1,
                                         featuredFilament: nil, printers: [.init(id: printer.id, name: printer.title, phase: .printing,
                                                                                progress: 20, reportedAt: oldDate)],
                                         isDemo: false, studioKey: studio.studioID)
        let refreshed = try require(reports.applying(to: saved, at: capture))
        precondition(refreshed.observedAt == oldDate && refreshed.printerCaptureDate == capture && refreshed.filamentCount == 12)
        precondition(refreshed.printers.first?.name == printer.title && refreshed.shouldPublishWidget(replacing: saved))
        precondition(reports.applying(to: refreshed, at: oldDate) == nil)
        precondition(!saved.shouldPublishWidget(replacing: refreshed))

        do {
            _ = try await api.health()
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 401 {}
        let foreign = try require(StudioPrinterRefreshTarget(origin: endpoint.origin, studioID: UUID().uuidString))
        do {
            _ = try await foreign.read(using: api)
            throw StudioAPIError.response
        } catch StudioAPIError.studioChanged {}
    }

    @MainActor private static func checkReplacementRecovery(_ fixture: Fixture, cache: URL, vault: TestPairings) async throws {
        let workspace = cache.appending(path: "replacement-recovery")
        let app = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        let address = try await app.connect(fixture.secondaryPairing)
        let baseline = try require(app.records("parts").dropFirst().first)
        let note = "Draft for the original Studio after replacement"
        try checkpoint("REPLACEMENT_OFFLINE")
        await app.refresh(force: true)
        var fields = baseline.fields
        fields["notes"] = .string(note)
        try await app.save(collection: "parts", record: baseline, fields: fields)
        let draft = try require(app.pending.first)

        try checkpoint("REPLACEMENT_AVAILABLE")
        await app.refresh(force: true)
        precondition(!app.online && app.pending == [draft] && app.studioID == fixture.studioID)
        let first: StudioReplacement
        do {
            _ = try await app.connect(address)
            throw StudioAPIError.response
        } catch let candidate as StudioReplacement {
            first = candidate
        }
        precondition(first.originalStudioID == fixture.studioID && first.pendingIDs == [draft.id])

        try checkpoint("REPLACEMENT_CHANGED")
        do {
            _ = try await app.connect(address, confirming: first)
            throw StudioAPIError.response
        } catch StudioConnectionIssue.changedStudio {}
        precondition(!app.online && app.studioID == fixture.studioID && app.pending == [draft])

        let latest: StudioReplacement
        do {
            _ = try await app.connect(address)
            throw StudioAPIError.response
        } catch let candidate as StudioReplacement {
            latest = candidate
        }
        precondition(latest.replacementStudioID != first.replacementStudioID)
        _ = try await app.connect(address, confirming: latest)
        precondition(app.online && app.studioID == latest.replacementStudioID && app.pending.isEmpty)
        let replacementPart = try require(app.records("parts").first { $0.recordID == baseline.recordID })
        precondition(replacementPart.version == baseline.version && replacementPart.text("notes") != note)

        let reopened = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        await reopened.restore(address)
        precondition(reopened.studioID == latest.replacementStudioID && reopened.pending.isEmpty)
        _ = try await reopened.connect(fixture.pairing)
        precondition(reopened.studioID == fixture.studioID && reopened.pending.isEmpty)
        let recovered = try require(reopened.records("parts").first { $0.recordID == baseline.recordID })
        precondition(recovered.text("notes") == note && recovered.version == (baseline.version ?? 0) + 1)
        let api = try require(reopened.api)
        let receipt: StudioFields = try await api.read("fixture/address-operation")
        precondition(receipt["operation_id"]?.string.flatMap(UUID.init(uuidString:)) == draft.id)
        try checkpoint("GATEWAY_ORIGINAL")
    }

    @MainActor private static func checkObservationRetry(studio: PhoneStudio, filament: Int,
                                                         profile: Int, tile: String) async throws {
        try checkpoint("LOSE_OBSERVATION_REPLIES")
        let name = "Ambiguous print acknowledgment"
        let fields: StudioFields = ["name": .string(name), "printed_on": .string("2026-12-05")]
        let id = try require(studio.studioID)
        var attempt = StudioObservationAttempt()
        let operation = attempt.operation(for: fields, studio: id)
        do {
            try await studio.logPrint(for: filament, fields: fields, operation: operation)
            throw StudioAPIError.response
        } catch StudioObservationIssue.unconfirmed(true) {}
        let retry = attempt.operation(for: fields, studio: id)
        precondition(retry == operation)
        try checkpoint("ROLL_BACK_OBSERVATION_ENDPOINTS")
        do {
            try await studio.logPrint(for: filament, fields: fields, operation: retry)
            throw StudioAPIError.response
        } catch StudioObservationIssue.unconfirmed(false) {}
        // A fresh negotiation sees the old capability, but the unresolved operation still uses its protected route.
        _ = try await studio.connect(studio.selectedAddress)
        precondition(studio.studioID == id)
        do {
            try await studio.logPrint(for: filament, fields: fields, operation: retry)
            throw StudioAPIError.response
        } catch StudioObservationIssue.unconfirmed(false) {}
        precondition(studio.printHistory(for: filament)?.filter { $0.title == name }.count == 1)
        try checkpoint("RESTORE_OBSERVATION_ENDPOINTS")
        _ = try await studio.connect(studio.selectedAddress)
        try await studio.logPrint(for: filament, fields: fields, operation: retry)
        precondition(studio.printHistory(for: filament)?.filter { $0.title == name }.count == 1)
        var separate = StudioObservationAttempt()
        let anotherPrint = separate.operation(for: fields, studio: id)
        try await studio.logPrint(for: filament, fields: fields, operation: anotherPrint)
        precondition(studio.printHistory(for: filament)?.filter { $0.title == name }.count == 2)

        let observation = "Ambiguous sample acknowledgment"
        let sample: StudioFields = ["notes": .string(observation), "favorite": .bool(true)]
        let surfaceOperation = attempt.operation(for: sample, studio: id)
        let connection = studio.connectionID
        do {
            try await studio.logSurfaceResult(for: tile, fields: sample, operation: surfaceOperation, connectionID: connection)
            throw StudioAPIError.response
        } catch StudioObservationIssue.unconfirmed(true) {}
        try await studio.logSurfaceResult(for: tile, fields: sample, operation: surfaceOperation, connectionID: connection)
        try await studio.refreshSurfaceSamples(for: profile)
        let results = try require(studio.surfaceSamples(for: profile)?.first { $0["code"]?.string == tile }?["results"]?.array)
        precondition(results.filter { $0.object?["notes"]?.string == observation }.count == 1)
    }

    @MainActor private static func checkAddressChange(_ fixture: Fixture, cache: URL, vault: TestPairings) async throws {
        let workspace = cache.appending(path: "address-change")
        let original = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        let address = try await original.connect(fixture.origin)
        let part = try require(original.records("parts").first)
        let revision = try require(part.version)
        let before = part.text("notes")
        let note = "Queued on the original Studio address"
        let addressKey = SHA256.hash(data: Data(address.utf8)).map { String(format: "%02x", $0) }.joined()
        let identity = try require(UUID(uuidString: fixture.studioID))
        let canonical = workspace.appending(path: "studio-" + identity.uuidString.lowercased() + ".json")
        let oldCopy = workspace.appending(path: addressKey + ".json")
        let oldAlias = workspace.appending(path: addressKey + ".alias")

        try checkpoint("OLD_ADDRESS_OFFLINE")
        await original.refresh(force: true)
        precondition(!original.online)
        var fields = part.fields
        fields["notes"] = .string(note)
        try await original.save(collection: "parts", record: part, fields: fields)
        let draft = try require(original.pending.first)

        // Leave the exact pending queue in the pre-upgrade origin-file layout.
        try FileManager.default.moveItem(at: canonical, to: oldCopy)
        try FileManager.default.removeItem(at: oldAlias)
        let reopened = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        await reopened.restore(address)
        precondition(!reopened.online && reopened.pending == [draft] && reopened.studioID == fixture.studioID)

        _ = try await reopened.connect(fixture.foreignPairing)
        let foreignPart = try require(reopened.records("parts").first { $0.recordID == part.recordID })
        precondition(reopened.studioID != fixture.studioID && reopened.pending.isEmpty)
        precondition(foreignPart.text("notes") == before && foreignPart.version == revision)

        // A fresh instance pairing to another address must discover the older same-UUID file.
        let moved = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        let newAddress = try await moved.connect(fixture.secondaryPairing)
        precondition(newAddress != address && moved.studioID == fixture.studioID && moved.pending.isEmpty)
        let updated = try require(moved.records("parts").first { $0.recordID == part.recordID })
        precondition(updated.text("notes") == note && updated.version == revision + 1)
        let api = try require(moved.api)
        let receipt: StudioFields = try await api.read("fixture/address-operation")
        precondition(receipt["operation_id"]?.string.flatMap(UUID.init(uuidString:)) == draft.id)
        precondition(FileManager.default.fileExists(atPath: oldCopy.path), "The older full copy was kept for recovery.")

        let former = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        await former.restore(address)
        precondition(!former.online && former.pending.isEmpty && former.records("parts").contains(updated))

        try checkpoint("OLD_ADDRESS_ONLINE")
        await former.refresh(force: true)
        precondition(former.online && former.pending.isEmpty && former.records("parts").contains(updated))

        // Losing the authoritative file must not turn the retained old queue back into drafts.
        let held = workspace.appending(path: "held-canonical")
        try FileManager.default.moveItem(at: canonical, to: held)
        defer { try? FileManager.default.moveItem(at: held, to: canonical) }
        try FileManager.default.removeItem(at: oldAlias)
        let unavailable = PhoneStudio(cacheDirectory: workspace, pairingStore: vault.store)
        await unavailable.restore(address)
        precondition(!unavailable.hasStudio && unavailable.pending.isEmpty && unavailable.problem != nil)
    }

    @MainActor private static func checkOfflineRebase(writer: PhoneStudio, address: String,
                                                      cache: URL, vault: TestPairings) async throws {
        let api = try require(writer.api)
        let quantity: StudioRecord = try await api.write("parts", method: "POST",
            body: ["name": .string("Conflict quantity"), "quantity": .int(2), "notes": .string("Base notes")] as StudioFields)
        let clearance: StudioRecord = try await api.write("parts", method: "POST",
            body: ["name": .string("Conflict clearance"), "quantity": .int(4)] as StudioFields)
        let printer = try require(writer.records("devices").first { $0.text("model") == "P2S" })
        let originalLoads = try require(printer.fields["loads"]?.object)
        let oldRear = try require(originalLoads["rear"]?.int)
        let newRear = try require(writer.records("filaments").compactMap(\.recordID).first { $0 != oldRear })
        precondition(originalLoads["ams2"] != nil)
        let palette = try require(writer.records("palettes").first { paletteMembers($0).count >= 3 })
        let originalMembers = paletteMembers(palette)
        let draftCache = cache.appending(path: "conflict-drafts")
        let legacyCache = cache.appending(path: "old-conflict-drafts")
        let draft = PhoneStudio(cacheDirectory: draftCache, pairingStore: vault.store)
        let legacy = PhoneStudio(cacheDirectory: legacyCache, pairingStore: vault.store)
        _ = try await draft.connect(address)
        _ = try await legacy.connect(address)

        try checkpoint("DISCONNECT")
        await draft.refresh(force: true)
        await legacy.refresh(force: true)
        precondition(!draft.online && !legacy.online)
        var notes = quantity.fields
        notes["notes"] = .string("Phone-only notes")
        try await draft.save(collection: "parts", record: quantity, fields: notes)
        var cleared = clearance.fields
        cleared["quantity"] = .null
        try await draft.save(collection: "parts", record: clearance, fields: cleared)
        var phoneLoad = printer.fields
        phoneLoad["loads"] = .object(originalLoads.filter { $0.key != "ams2" })
        try await draft.save(collection: "devices", record: printer, fields: phoneLoad)
        var localMembers = originalMembers
        let localParts = try require(localMembers[0]["parts"]?.int) + 1
        localMembers[0]["parts"] = .int(localParts)
        try await draft.save(collection: "palettes", record: palette, fields: withMembers(localMembers, in: palette))
        try await legacy.save(collection: "parts", record: quantity, fields: notes)
        let legacyID = try require(legacy.pending.first?.id)
        let file = try require(FileManager.default.contentsOfDirectory(at: legacyCache, includingPropertiesForKeys: nil)
            .first { $0.pathExtension == "json" })
        var copy = try require(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        copy.removeValue(forKey: "mutationBaselines")
        try JSONSerialization.data(withJSONObject: copy).write(to: file, options: .atomic)

        let restored = PhoneStudio(cacheDirectory: draftCache, pairingStore: vault.store)
        let restoredLegacy = PhoneStudio(cacheDirectory: legacyCache, pairingStore: vault.store)
        await restored.restore(address)
        await restoredLegacy.restore(address)
        precondition(restored.pending.map(\.id) == draft.pending.map(\.id) && !restored.online)
        precondition(restoredLegacy.pending.first?.id == legacyID && !restoredLegacy.online)

        try checkpoint("RECONNECT")
        var peerQuantity = quantity.fields
        peerQuantity["quantity"] = .int(9)
        let _: StudioRecord = try await api.write("parts/\(try require(quantity.recordID))", method: "PUT", body: peerQuantity)
        var peerClearance = clearance.fields
        peerClearance["location"] = .string("Peer-only location")
        let _: StudioRecord = try await api.write("parts/\(try require(clearance.recordID))", method: "PUT", body: peerClearance)
        var peerLoad = printer.fields
        peerLoad["loads"] = .object(originalLoads.merging(["rear": .int(newRear)]) { _, new in new })
        let _: StudioRecord = try await api.write("devices/\(try require(printer.recordID))", method: "PUT", body: peerLoad)
        var peerMembers = originalMembers
        peerMembers[1]["role"] = .string("Peer-only role")
        let _: StudioRecord = try await api.write("palettes/\(try require(palette.recordID))", method: "PUT",
                                                  body: withMembers(peerMembers, in: palette))

        await restored.refresh(force: true)
        precondition(restored.conflict?.recordID == quantity.recordID)
        try await restored.resolveConflict(keepEdit: true)
        let updatedQuantity = try require(restored.records("parts").first { $0.id == quantity.id })
        precondition(updatedQuantity.text("notes") == "Phone-only notes" && updatedQuantity.fields["quantity"] == .int(9))
        precondition(restored.conflict?.recordID == clearance.recordID)
        try await restored.resolveConflict(keepEdit: true)
        let updatedClearance = try require(restored.records("parts").first { $0.id == clearance.id })
        precondition(updatedClearance.text("location") == "Peer-only location" && updatedClearance.fields["quantity"] == .null)
        precondition(restored.conflict?.recordID == printer.recordID)
        try await restored.resolveConflict(keepEdit: true)
        let updatedPrinter = try require(restored.records("devices").first { $0.id == printer.id })
        let mergedLoads = try require(updatedPrinter.fields["loads"]?.object)
        precondition(mergedLoads["ams2"] == nil && mergedLoads["rear"] == .int(newRear))
        precondition(restored.conflict?.recordID == palette.recordID)
        try await restored.resolveConflict(keepEdit: true)
        let updatedPalette = try require(restored.records("palettes").first { $0.id == palette.id })
        let mergedMembers = paletteMembers(updatedPalette)
        precondition(mergedMembers.map { $0["spool_id"] } == originalMembers.map { $0["spool_id"] })
        precondition(mergedMembers[0]["parts"] == .int(localParts) && mergedMembers[1]["role"] == .string("Peer-only role"))
        precondition(restored.pending.isEmpty && restored.conflict == nil)

        await restoredLegacy.refresh(force: true)
        do {
            try await restoredLegacy.resolveConflict(keepEdit: true)
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 409 {
            precondition(error.localizedDescription.contains("older draft"))
            precondition(restoredLegacy.conflict?.id == legacyID && restoredLegacy.pending.first?.body?["notes"] == .string("Phone-only notes"))
        }
    }

    private static func paletteMembers(_ record: StudioRecord) -> [StudioFields] {
        record.fields["members"]?.array?.compactMap(\.object) ?? []
    }

    private static func withMembers(_ members: [StudioFields], in palette: StudioRecord) -> StudioFields {
        var fields = palette.fields
        fields["members"] = .array(members.map(StudioValue.object))
        return fields
    }

    @MainActor private static func checkPaletteRosterRebase(_ studio: PhoneStudio) async throws {
        await studio.refresh(force: true)
        let palette = try require(studio.records("palettes").first { paletteMembers($0).count >= 3 })
        let id = try require(palette.recordID)
        let endpoint = "palettes/\(id)"
        let api = try require(studio.api)
        let members = paletteMembers(palette)
        let known = Set(members.compactMap { $0["spool_id"]?.int })
        let newSpool = try require(studio.records("filaments").compactMap(\.recordID).first { !known.contains($0) })

        var peer = members
        peer[0]["role"] = .string("Peer role preserved by reorder")
        let _: StudioRecord = try await api.write(endpoint, method: "PUT", body: withMembers(peer, in: palette))
        var reordered = Array(members.reversed())
        reordered.remove(at: reordered.count - 2)
        reordered.append(["spool_id": .int(newSpool), "role": .string("Added on phone"), "parts": .int(3)])
        let afterPhoneRoster = try await resolvePalette(studio, original: palette, members: reordered)
        let saved = paletteMembers(afterPhoneRoster)
        precondition(saved.map { $0["spool_id"] } == reordered.map { $0["spool_id"] })
        precondition(saved.contains { $0["role"] == .string("Peer role preserved by reorder") })
        precondition(saved.last?["role"] == .string("Added on phone"))

        // When the phone edits only a band’s quantity, a peer reorder remains authoritative.
        let peerReordered = Array(saved.reversed())
        let _: StudioRecord = try await api.write(endpoint, method: "PUT",
                                                  body: withMembers(peerReordered, in: afterPhoneRoster))
        var local = saved
        let firstSpool = local[0]["spool_id"]
        let parts = try require(local[0]["parts"]?.int) + 1
        local[0]["parts"] = .int(parts)
        let afterPeerRoster = try await resolvePalette(studio, original: afterPhoneRoster, members: local)
        let final = paletteMembers(afterPeerRoster)
        precondition(final.map { $0["spool_id"] } == peerReordered.map { $0["spool_id"] })
        precondition(final.first { $0["spool_id"] == firstSpool }?["parts"] == .int(parts))
    }

    @MainActor private static func resolvePalette(_ studio: PhoneStudio, original: StudioRecord,
                                                 members: [StudioFields]) async throws -> StudioRecord {
        do {
            try await studio.save(collection: "palettes", record: original, fields: withMembers(members, in: original))
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 409 {}
        precondition(studio.conflict?.recordID == original.recordID)
        try await studio.resolveConflict(keepEdit: true)
        return try require(studio.records("palettes").first { $0.id == original.id })
    }

    @MainActor private static func loadSurfaceSample(_ jpeg: Data, from studio: PhoneStudio, address: String,
                                                    cache: URL, vault: TestPairings) async throws
        -> (profile: Int, history: [StudioFields], photo: PhonePhotoKey) {
        let profile = try require(studio.records("surface-profiles").first)
        let id = try require(profile.recordID)
        let revision = try require(profile.version)
        let filament = try require(studio.records("filaments").first?.recordID)
        let peer = PhoneStudio(cacheDirectory: cache.appending(path: "Surface Peer"), pairingStore: vault.store)
        await peer.restore(address)
        let api = try require(peer.api)
        var plate: StudioFields = ["id": .int(id), "revision": .int(revision),
                                  "mode": .string("single"), "filaments": .array([.int(filament)])]
        let plan: [StudioFields] = try await api.write("surfaces/plan", method: "POST", body: plate)
        let code = try require(plan.first?["code"]?.string)
        plate["expected_codes"] = .array([.string(code)])
        _ = try await api.transfer("surfaces/plate", method: "POST", body: JSONEncoder().encode(plate))

        await studio.refresh()
        try await studio.refreshSurfaceSamples(for: id)
        let prepared = try require(studio.surfaceSamples(for: id)?.first { $0["code"]?.string == code })
        precondition(prepared["results"]?.array == [])
        let cursor = try require(studio.surfaceSampleCursor)
        let result: StudioRecord = try await api.write("surfaces/tiles/\(code)/results", method: "POST",
            body: ["notes": StudioValue.string("Observed on another client"),
                   "photo": .string("data:image/jpeg;base64," + jpeg.base64EncodedString())])
        let photoID = try require(result.recordID)
        await studio.refresh()
        precondition((studio.surfaceSampleCursor ?? 0) > cursor)
        try await studio.refreshSurfaceSamples(for: id)
        let history = try require(studio.surfaceSamples(for: id))
        let updated = try require(history.first { $0["code"]?.string == code })
        precondition(updated["results"]?.array?.first?.object?["notes"]?.string == "Observed on another client")
        let key = try require(studio.photoKey(for: "surfaces/results/\(photoID)/photo"))
        let received = try await studio.photo(for: key, connection: studio.connectionID)
        precondition(received == jpeg)
        return (id, history, key)
    }

    @MainActor private static func checkLongExport(_ studio: PhoneStudio) async throws {
        let file = try await studio.download("fixture/slow-export", fallback: "test.stl")
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let bytes = try Data(contentsOf: file)
        precondition(bytes == Data("completed export".utf8))
    }

    @MainActor private static func checkPendingSwatchArtifacts(_ studio: PhoneStudio) async throws {
        let api = try require(studio.api)
        func makeFilament(_ name: String, printed: Bool = false) async throws -> StudioRecord {
            try await api.write("filaments", method: "POST", body: ["name": .string(name), "material": .string("PLA"),
                "color": .string("#AA7744"), "swatched": .bool(printed)] as StudioFields)
        }
        func changed(_ row: StudioRecord, key: String, value: StudioValue) async throws {
            var fields = row.fields
            fields[key] = value
            try await studio.save(collection: "filaments", record: row, fields: fields)
        }
        func projected(_ row: StudioRecord) throws -> StudioRecord {
            try require(studio.records("filaments").first { $0.id == row.id })
        }
        func filename(_ row: StudioRecord) throws -> String {
            String(format: "F-%04d-tile.stl", try require(row.recordID))
        }

        let note = try await makeFilament("Swatch export notes")
        let markPrinted = try await makeFilament("Swatch export marked printed")
        let markWaiting = try await makeFilament("Swatch export moved to queue", printed: true)
        let printedLocation = try await makeFilament("Swatch export location", printed: true)
        let painted = try await makeFilament("Swatch export changed color")
        let blocker: StudioRecord = try await api.write("parts", method: "POST",
            body: ["name": .string("Swatch export sync conflict")] as StudioFields)
        let initialHouse: StudioFields = try await api.read("swatch-style")
        let houseVersion = try require(initialHouse["version"])
        let _: StudioFields = try await api.write("swatch-style", method: "PUT", body: ["version": houseVersion,
            "style": .string("tile"), "fields": .array([.string("id")]), "text_filament": .string("same"),
            "sticker": .bool(false)] as StudioFields)
        await studio.refresh(force: true)

        var peerFields = blocker.fields
        peerFields["notes"] = .string("Saved by the other client")
        let _: StudioRecord = try await api.write("parts/\(try require(blocker.recordID))", method: "PUT", body: peerFields)
        var phoneFields = blocker.fields
        phoneFields["notes"] = .string("Saved on the phone")
        do {
            try await studio.save(collection: "parts", record: blocker, fields: phoneFields)
            throw StudioAPIError.response
        } catch let error as StudioAPIError where error.status == 409 {
            precondition(studio.online && studio.conflict != nil)
        }

        try await changed(note, key: "notes", value: .string("Inventory note unrelated to printing"))
        let noteProjection = try projected(note)
        precondition(noteProjection.flag("pending"))
        let safeRecipe = try require(studio.swatchBenchRecipe(for: noteProjection))
        precondition(!studio.previewWaitsForFilamentSync("previews/swatch", body: safeRecipe))
        precondition(studio.swatchBenchLibraryRecipe(waitingOnly: true) != nil)
        precondition(studio.swatchBenchLibraryRecipe(waitingOnly: false) != nil)

        try await changed(printedLocation, key: "location", value: .string("New location for printed filament"))
        precondition(studio.swatchBenchLibraryRecipe(waitingOnly: true) != nil)
        precondition(studio.swatchBenchLibraryRecipe(waitingOnly: false) == nil)

        try await changed(markPrinted, key: "swatched", value: .bool(true))
        let markedProjection = try projected(markPrinted)
        precondition(markedProjection.flag("swatched") && studio.swatchBenchRecipe(for: markedProjection) != nil)
        precondition(studio.swatchBenchLibraryRecipe(waitingOnly: true) == nil)
        try await changed(markWaiting, key: "swatched", value: .bool(false))
        let waitingProjection = try projected(markWaiting)
        precondition(!waitingProjection.flag("swatched") && studio.swatchBenchRecipe(for: waitingProjection) != nil)

        try await changed(painted, key: "color", value: .string("#1144CC"))
        let paintedProjection = try projected(painted)
        precondition(studio.swatchBenchRecipe(for: paintedProjection) == nil)
        let paintedID = try require(painted.recordID)
        precondition(studio.previewWaitsForFilamentSync("previews/swatch", body: ["filament_id": .int(paintedID)]))
        let createdFields: StudioFields = ["name": .string("Swatch export pending create"), "material": .string("PLA"),
                                           "color": .string("#44AA55")]
        try await studio.save(collection: "filaments", record: nil, fields: createdFields)
        let created = try require(studio.records("filaments").first { $0.title == createdFields["name"]?.string })
        precondition(created.flag("pending") && created.recordID == nil)
        precondition(studio.swatchBenchRecipe(for: created) == nil)
        precondition(studio.swatchBenchRecipe(for: created, usingPrintProfile: true) == nil)
        precondition(studio.swatchBenchRecipe(for: nil)?["filament_id"]?.int == 0)
        precondition(studio.swatchBenchLibraryRecipe(waitingOnly: true) == nil && studio.swatchBenchLibraryRecipe(waitingOnly: false) == nil)

        // The same checked recipe remains usable for both delivery paths on an unaffected spool.
        let safeSTL = try await studio.download("exports/swatch", body: safeRecipe, fallback: "swatch.stl")
        defer { try? FileManager.default.removeItem(at: safeSTL.deletingLastPathComponent()) }
        let safeName = try filename(note)
        precondition(safeSTL.lastPathComponent == safeName)
        let slicer = try await studio.openInHostSlicer(.swatch, fields: safeRecipe, connectionID: studio.connectionID)
        precondition(slicer == "Fixture slicer: \(safeName)")

        try await studio.resolveConflict(keepEdit: false)
        let mappedID = studio.swatchBenchFilamentID(for: created.id)
        let confirmed = try require(studio.records("filaments").first { $0.id == mappedID })
        precondition(studio.pending.isEmpty && confirmed.recordID != nil && confirmed.title == created.title)
        let readyRecipe = try require(studio.swatchBenchRecipe(for: confirmed))
        let newSTL = try await studio.download("exports/swatch", body: readyRecipe, fallback: "swatch.stl")
        defer { try? FileManager.default.removeItem(at: newSTL.deletingLastPathComponent()) }
        let confirmedName = try filename(confirmed)
        precondition(newSTL.lastPathComponent == confirmedName)
        let opened = try await studio.openInHostSlicer(.swatch, fields: readyRecipe, connectionID: studio.connectionID)
        precondition(opened == "Fixture slicer: \(confirmedName)")

        let readyQueue = try require(studio.swatchBenchLibraryRecipe(waitingOnly: true))
        let queueArchive = try await studio.download("exports/library", body: readyQueue, fallback: "print-queue.zip")
        defer { try? FileManager.default.removeItem(at: queueArchive.deletingLastPathComponent()) }
        let queueBytes = try Data(contentsOf: queueArchive)
        let markedName = try filename(markPrinted)
        let waitingName = try filename(markWaiting)
        precondition(queueBytes.range(of: Data(markedName.utf8)) == nil)
        precondition(queueBytes.range(of: Data(waitingName.utf8)) != nil && queueBytes.range(of: Data(confirmedName.utf8)) != nil)

        let readyLibrary = try require(studio.swatchBenchLibraryRecipe(waitingOnly: false))
        let libraryArchive = try await studio.download("exports/library", body: readyLibrary, fallback: "swatches.zip")
        defer { try? FileManager.default.removeItem(at: libraryArchive.deletingLastPathComponent()) }
        let libraryBytes = try Data(contentsOf: libraryArchive)
        precondition(libraryBytes.range(of: Data(markedName.utf8)) != nil)
        precondition(libraryBytes.range(of: Data(waitingName.utf8)) != nil && libraryBytes.range(of: Data(confirmedName.utf8)) != nil)
    }

    @MainActor private static func checkReviewedSwatchArtifacts(_ studio: PhoneStudio) async throws {
        let peer = try require(studio.api)
        func make(_ name: String, color: String, printed: Bool = false) async throws -> StudioRecord {
            try await peer.write("filaments", method: "POST", body: ["name": .string(name), "material": .string("PLA"),
                "color": .string(color), "swatched": .bool(printed)] as StudioFields)
        }
        func change(_ row: StudioRecord, key: String, value: StudioValue) async throws -> StudioRecord {
            var fields = row.fields
            fields[key] = value
            return try await peer.write("filaments/\(try require(row.recordID))", method: "PUT", body: fields)
        }
        func review(_ base: StudioRecord, _ accent: StudioRecord) throws -> StudioFields {
            let current = try require(studio.records("filaments").first { $0.id == base.id })
            let recipe = try require(studio.swatchBenchRecipe(for: current))
            precondition(recipe["filament_id"]?.int == base.recordID)
            precondition(recipe["filament_version"]?.int == base.version)
            precondition(recipe["text_filament_version"]?.int == accent.version)
            return recipe
        }
        func expectConflict(_ message: String, _ request: () async throws -> Void) async throws {
            do {
                try await request()
                throw StudioAPIError.response
            } catch let error as StudioAPIError where error.status == 409 {
                precondition(error.localizedDescription.lowercased().contains(message))
            }
        }
        func rejectSwatch(_ recipe: StudioFields, message: String) async throws {
            try await expectConflict(message) {
                let file = try await studio.download("exports/swatch", body: recipe, fallback: "stale.3mf")
                try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
            }
            try await expectConflict(message) {
                _ = try await studio.openInHostSlicer(.swatch, fields: recipe, connectionID: studio.connectionID)
            }
        }

        let firstBase = try await make("Reviewed swatch base", color: "#D41C25")
        let firstAccent = try await make("Reviewed swatch accent", color: "#F0F0F0", printed: true)
        let accentID = try require(firstAccent.recordID)
        let savedHouse = try require(studio.swatchStyle["version"])
        let style: StudioFields = try await peer.write("swatch-style", method: "PUT", body: ["version": savedHouse,
            "style": .string("tile"), "sticker": .bool(false), "fields": .array([.string("id")]),
            "text_filament": .int(accentID)] as StudioFields)
        await studio.refresh(force: true)
        let firstReview = try review(firstBase, firstAccent)
        precondition(firstReview["house_version"] == style["version"])

        let secondBase = try await change(firstBase, key: "color", value: .string("#262AD7"))
        try await rejectSwatch(firstReview, message: "swatch filament changed")
        await studio.refresh(force: true)
        let secondReview = try review(secondBase, firstAccent)
        precondition(secondReview["house_version"] == firstReview["house_version"])

        let secondAccent = try await change(firstAccent, key: "color", value: .string("#5FBB45"))
        try await rejectSwatch(secondReview, message: "text filament changed")
        await studio.refresh(force: true)
        let latest = try review(secondBase, secondAccent)
        let baseID = try require(secondBase.recordID)
        let filename = String(format: "F-%04d-tile.3mf", baseID)
        let project = try await studio.download("exports/swatch", body: latest, fallback: "fresh.3mf")
        defer { try? FileManager.default.removeItem(at: project.deletingLastPathComponent()) }
        let projectData = try Data(contentsOf: project)
        precondition(project.lastPathComponent == filename && projectData.starts(with: [0x50, 0x4b]))
        let opened = try await studio.openInHostSlicer(.swatch, fields: latest, connectionID: studio.connectionID)
        precondition(opened == "Fixture slicer: \(filename)")

        let queue = try require(studio.swatchBenchLibraryRecipe(waitingOnly: true))
        let expected = try require(queue["expected_filaments"]?.array)
        let baseVersion = try require(secondBase.version)
        precondition(expected.contains(.object(["id": .int(baseID), "version": .int(baseVersion)])))
        _ = try await change(secondBase, key: "swatched", value: .bool(true))
        try await expectConflict("swatch queue changed") {
            let file = try await studio.download("exports/library", body: queue, fallback: "stale-queue.zip")
            try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
        }
        await studio.refresh(force: true)
        let readyQueue = try require(studio.swatchBenchLibraryRecipe(waitingOnly: true))
        let readyRows = try require(readyQueue["expected_filaments"]?.array)
        precondition(readyRows.count == expected.count - 1 && !readyRows.contains { $0.object?["id"]?.int == baseID })
        let archive = try await studio.download("exports/library", body: readyQueue, fallback: "fresh-queue.zip")
        defer { try? FileManager.default.removeItem(at: archive.deletingLastPathComponent()) }
        let archiveData = try Data(contentsOf: archive)
        precondition(archiveData.starts(with: [0x50, 0x4b]) && archiveData.range(of: Data(filename.utf8)) == nil)
    }

    @MainActor private static func loadLabelPhoto(_ data: Data, from studio: PhoneStudio) async throws -> PhonePhotoKey {
        let filament = try require(studio.records("filaments").first)
        let id = try require(filament.recordID)
        var fields = filament.fields
        fields["photo"] = .string("data:image/jpeg;base64," + data.base64EncodedString())
        try await studio.save(collection: "filaments", record: filament, fields: fields)
        let updated = try require(studio.records("filaments").first { $0.recordID == id })
        precondition(updated.flag("has_photo"))
        let key = try require(studio.photoKey(for: "filaments/\(id)/photo", revision: updated.version))
        let received = try await studio.photo(for: key, connection: studio.connectionID)
        precondition(received == data)
        if !studio.usesLegacyHost, let version = key.revision, version > 1 {
            let stale = PhonePhotoKey(studio: key.studio, resource: key.resource, revision: version - 1)
            do {
                _ = try await studio.photo(for: stale, connection: studio.connectionID)
                throw StudioAPIError.response
            } catch let error as StudioAPIError where error.status == 409 {}
        }
        return key
    }

    private static func checkPhotoBudget(_ data: Data, under folder: URL) throws {
        let cache = PhonePhotoCache(directory: folder.appending(path: "Budget Test"), byteBudget: data.count)
        let first = PhonePhotoKey(studio: "test", resource: "filaments/1/photo", revision: 1)
        let second = PhonePhotoKey(studio: "test", resource: "filaments/1/photo", revision: 2)
        try cache.store(data, for: first)
        try cache.store(data, for: second)
        precondition(cache.read(first) == nil && cache.read(second) == data, "The cache must respect its byte budget.")
        cache.remove(second)
        precondition(cache.read(second) == nil)
    }

    private static func photoFixture() throws -> Data {
        let size = 4
        let context = try require(CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceRGB(),
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(red: 0.18, green: 0.52, blue: 0.63, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: size, height: size))
        let image = try require(context.makeImage())
        let data = NSMutableData()
        let output = try require(CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil))
        CGImageDestinationAddImage(output, image, nil)
        precondition(CGImageDestinationFinalize(output))
        return data as Data
    }

    @MainActor private static func checkPrintHistory(filament: Int, writer: PhoneStudio, address: String,
                                                     cache: URL, vault: TestPairings, photo: Data) async throws {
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
                                                         "printed_on": .string("2026-12-05"),
                                                         "photo": .string("data:image/jpeg;base64," + photo.base64EncodedString())])
        await observer.refresh()
        precondition(changed.withLock { $0 }, "An open detail view must observe snapshot updates.")
        let entry = try require(observer.printHistory(for: filament)?.first)
        precondition(entry.title == "Print on second client")

        let queue = try await observer.printQueue(printer: nil, before: nil, connection: observer.connectionID)
        let job = try require(queue.history.first { $0.name == entry.title })
        precondition(job.id < 0 && job.phaseTitle == "Completed" && job.plateResource == nil)
        let preview = try require(job.previewResource)
        let reviewedPhoto = try await observer.printQueueImage(preview, connection: observer.connectionID)
        precondition(reviewedPhoto == photo)
        let printer = try require(queue.printers.first)
        let filtered = try await observer.printQueue(printer: printer.id, before: nil, connection: observer.connectionID)
        precondition(!filtered.history.contains { $0.id == job.id })

        try await observer.removePrint(try require(entry.recordID), from: filament)
        await writer.refresh()
        precondition(observer.printHistory(for: filament) == [] && writer.printHistory(for: filament) == [])
    }

    @MainActor private static func checkLegacyUpgrade(address: String, studioID: String, cache: URL,
                                                       vault: TestPairings, photo: Data) async throws {
        try checkpoint("LEGACY_HOST")
        let protected = PhoneStudio(cacheDirectory: cache, pairingStore: vault.store)
        await protected.restore(address)
        precondition(protected.studioID == studioID && !protected.online && protected.problem != nil)
        precondition(protected.records("filaments").contains { $0.title == "Paired phone test" })

        let legacyCache = cache.appending(path: "legacy", directoryHint: .isDirectory)
        let legacy = PhoneStudio(cacheDirectory: legacyCache, pairingStore: vault.store)
        _ = try await legacy.connect(address)
        precondition(legacy.online && legacy.usesLegacyHost)
        let legacyPhoto = try await loadLabelPhoto(photo, from: legacy)
        let filament = try require(legacy.records("filaments").first?.recordID)
        precondition(legacy.printHistory(for: filament) == nil)
        try await legacy.logPrint(for: filament, fields: ["name": .string("Legacy cached print"),
                                                         "printed_on": .string("2026-12-05")])
        try checkpoint("LOSE_LEGACY_OBSERVATION_REPLY")
        do {
            try await legacy.logPrint(for: filament, fields: ["name": .string("Legacy unconfirmed print"),
                                                             "printed_on": .string("2026-12-05")], operation: UUID())
            throw StudioAPIError.response
        } catch StudioObservationIssue.unconfirmed(false) {}
        try await legacy.refreshPrintHistory(for: filament)
        let history = try require(legacy.printHistory(for: filament))
        precondition(history.contains { $0.title == "Legacy cached print" })
        precondition(history.filter { $0.title == "Legacy unconfirmed print" }.count == 1)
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
        let cachedPhoto = try await offline.photo(for: legacyPhoto, connection: offline.connectionID)
        precondition(cachedPhoto == photo)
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
        let previousPhoto = try await offline.photo(for: legacyPhoto, connection: offline.connectionID)
        precondition(previousPhoto == nil)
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
