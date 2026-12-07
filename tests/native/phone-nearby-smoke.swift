import Foundation
import Synchronization

@main
struct PhoneNearbySmoke {
    private struct Fixture: Decodable {
        let owner: URL
        let nearby: URL
        let studioID: String
        let pin: String
        let cache: URL
    }

    private struct Invite: Decodable {
        let invite: URL
    }

    private struct Comparison: Decodable {
        let state: String
        let session: String?
        let code: String?
    }

    private final class TestPairings: Sendable {
        private let pairings = Mutex<[URL: StudioPeerPairing]>([:])

        var store: StudioPairingStore {
            StudioPairingStore(
                read: { origin in self.pairings.withLock { $0[origin] } },
                write: { origin, pairing in self.pairings.withLock { $0[origin] = pairing } }
            )
        }
    }

    private struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private static func require(_ condition: Bool, _ message: String) throws {
        if !condition { throw Failure(message: message) }
    }

    static func main() async throws {
        guard let line = readLine() else { throw Failure(message: "Missing disposable Studio fixture.") }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(line.utf8))
        let owner = StudioAPI(origin: fixture.owner)
        let qr = try await pairByInvite(owner: owner, fixture: fixture)
        let number = try await pairByComparison(owner: owner, fixture: fixture)
        try require(qr.deviceID != number.deviceID, "The two iPhones did not receive distinct device grants.")

        let qrEndpoint = try StudioEndpoint(nearby: qr)
        let codeEndpoint = try StudioEndpoint(nearby: number)
        let first = try await qrEndpoint.probe()
        let second = try await codeEndpoint.probe()
        try require(first.studioID == fixture.studioID && second == first && !first.demo,
                    "The paired endpoints did not identify the same authoritative Studio.")

        let vault = TestPairings()
        let phone = PhoneStudio(cacheDirectory: fixture.cache, pairingStore: vault.store)
        let address = try await phone.connect(nearby: qr)
        let saved = try vault.store.read(fixture.nearby)
        try require(address == fixture.nearby.absoluteString && phone.online && phone.studioID == fixture.studioID
                    && saved == qrEndpoint.pairing,
                    "PhoneStudio did not persist its verified grant under the canonical URL.")
        try require(phone.backgroundPrinterOrigin == nil, "A full Nearby token became eligible for background refresh.")
        try await verifyWrongStudio(number, in: phone, fixture: fixture, vault: vault, saved: saved)

        let name = "Paired iPhone test filament"
        try await phone.save(collection: "filaments", record: nil,
                             fields: ["name": .string(name), "material": .string("PLA"), "color": .string("#92514E")])
        let byCode: StudioSnapshot = try await codeEndpoint.makeAPI().read("sync/snapshot")
        let ownerSnapshot: StudioSnapshot = try await owner.read("sync/snapshot")
        let edits = byCode.collections["filaments", default: []].filter { $0.text("name") == name }
        try require(edits.count == 1 && byCode == ownerSnapshot, "The paired edit was not shared by both clients.")

        let resumed = PhoneStudio(cacheDirectory: fixture.cache, pairingStore: vault.store)
        await resumed.restore(address)
        try require(resumed.online && resumed.studioID == fixture.studioID && resumed.records("filaments").contains {
            $0.text("name") == name
        }, "The iPhone could not reconnect using its persisted Nearby grant.")
        _ = try await owner.transfer("sharing/devices/\(qr.deviceID)", method: "DELETE", body: Data("{}".utf8))
        do {
            _ = try await qrEndpoint.makeAPI().health()
            throw Failure(message: "A revoked device still has workspace access.")
        } catch let error as StudioAPIError where error.status == 401 {}
        _ = try await codeEndpoint.makeAPI().health()
        print("iPhone Nearby invite and five-digit comparison passed over pinned HTTPS. Both grants synced, reconnect worked, and revocation affected only its target.")
    }

    private static func pairByInvite(owner: StudioAPI, fixture: Fixture) async throws -> StudioNearbyGrant {
        let issued: Invite = try await owner.write("sharing/invites", method: "POST", body: [String: String]())
        let invitation = try StudioNearbyInvite(issued.invite)
        let grant = try await invitation.redeem(deviceName: "Fixture iPhone by QR")
        try require(grant.pin == fixture.pin && grant.endpoint.origin == fixture.nearby,
                    "The QR invite did not preserve the TLS identity and canonical origin.")
        do {
            _ = try await invitation.redeem(deviceName: "Duplicate QR claimant")
            throw Failure(message: "An already redeemed QR invite was accepted.")
        } catch is StudioNearbyPairingError {}
        return grant
    }

    private static func pairByComparison(owner: StudioAPI, fixture: Fixture) async throws -> StudioNearbyGrant {
        let waiting: Comparison = try await owner.write("sharing/comparison", method: "POST", body: ["action": "open"])
        try require(waiting.state == "waiting", "The Linux side did not open its comparison window.")
        let endpoint = StudioNearbyEndpoint(name: "Disposable Studio", studioID: fixture.studioID, origin: fixture.nearby)
        let attempt = try await StudioNearbyAttempt.open(endpoint, deviceName: "Fixture iPhone by code")
        let matching: Comparison = try await owner.read("sharing/comparison")
        try require(matching.state == "compare" && attempt.code.utf8.count == 5 && attempt.code == matching.code,
                    "The Linux and iPhone displays did not calculate identical five-digit codes.")
        guard let session = matching.session else { throw Failure(message: "Missing Linux pairing session.") }
        async let completed = attempt.confirm()
        try await Task.sleep(for: .milliseconds(250))
        let approved: Comparison = try await owner.write("sharing/comparison", method: "POST",
                                                         body: ["action": "approve", "session": session])
        try require(approved.state == "approved", "The Linux approval did not reach the pairing session.")
        let grant = try await completed
        try require(grant.pin == fixture.pin && grant.endpoint.studioID == fixture.studioID,
                    "The number-comparison grant is not bound to the expected Studio.")
        return grant
    }

    private static func verifyWrongStudio(_ grant: StudioNearbyGrant, in phone: PhoneStudio, fixture: Fixture,
                                          vault: TestPairings, saved: StudioPeerPairing?) async throws {
        let anotherID = UUID().uuidString.lowercased()
        let foreign = StudioNearbyEndpoint(name: grant.endpoint.name, studioID: anotherID, origin: fixture.nearby)
        let wrongStudio = StudioNearbyGrant(endpoint: foreign, deviceID: grant.deviceID,
                                           pin: grant.pin, accessToken: grant.accessToken)
        do {
            _ = try await phone.connect(nearby: wrongStudio)
            throw Failure(message: "PhoneStudio connected a grant claiming an incorrect studio UUID.")
        } catch StudioAPIError.studioChanged {
        } catch StudioConnectionIssue.changedStudio {}
        let retained = try vault.store.read(fixture.nearby)
        try require(retained == saved && phone.studioID == fixture.studioID,
                    "An unverified Studio replaced the previous pairing or workspace.")
    }
}
