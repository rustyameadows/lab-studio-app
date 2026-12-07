import Foundation
import Security

nonisolated enum StudioConnectionIssue: LocalizedError {
    case address
    case encryptedConnectionRequired
    case demoRequired
    case unexpectedService
    case changedStudio
    case pairingCode
    case savePairing
    case legacyEditRequiresConnection

    var errorDescription: String? {
        switch self {
        case .address:
            "Enter the studio’s address and port, if it uses one."
        case .encryptedConnectionRequired:
            "Use HTTPS for this studio address."
        case .demoRequired:
            "A local HTTP address must open a Lab Studio demo."
        case .unexpectedService:
            "The address didn’t respond as a compatible Lab Studio service."
        case .changedStudio:
            "This address now opens a different studio. Choose Connect to open it."
        case .pairingCode:
            "Paste the complete pairing code from your Lab Studio gateway."
        case .savePairing:
            "The iPhone could not access the studio pairing in Keychain."
        case .legacyEditRequiresConnection:
            "Reconnect to this Studio to save edits. Offline editing requires a Studio host update."
        }
    }
}

nonisolated struct StudioEndpoint: Equatable, Sendable {
    let origin: URL
    let pairing: StudioPeerPairing?

    init(_ input: String) throws {
        let value = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.hasPrefix(PairingCode.prefix) {
            let code = try PairingCode(value)
            let endpoint = try StudioEndpoint(address: code.origin, pairing: code.pairing)
            guard let host = endpoint.origin.host, host == "127.0.0.1" || Self.isPrivateIPv4(host),
                  endpoint.origin.scheme == "https" else { throw StudioConnectionIssue.pairingCode }
            self = endpoint
        } else {
            try self.init(address: value, pairing: nil)
        }
    }

    init(nearby grant: StudioNearbyGrant) throws {
        guard let host = grant.endpoint.origin.host(), let port = grant.endpoint.origin.port,
              StudioNearbyEndpoint.resolved(name: grant.endpoint.name, studioID: grant.endpoint.studioID,
                                            host: host, port: port)?.origin == grant.endpoint.origin
        else { throw StudioConnectionIssue.pairingCode }
        try self.init(address: grant.endpoint.origin.absoluteString,
                      pairing: StudioPeerPairing(fingerprint: grant.pin, token: grant.accessToken,
                                                  nearbyStudioID: grant.endpoint.studioID, nearbyDeviceID: grant.deviceID))
    }

    private init(address: String, pairing: StudioPeerPairing?) throws {
        let hasScheme = address.contains("://")
        guard var parts = URLComponents(string: hasScheme ? address : "https://" + address),
              let host = parts.host?.lowercased(), !host.isEmpty,
              let scheme = parts.scheme?.lowercased(), ["https", "http"].contains(scheme),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path == "" || parts.path == "/",
              parts.port.map({ (1...65535).contains($0) }) ?? true
        else { throw StudioConnectionIssue.address }

        let local = Self.isLocalDemoHost(host)
        parts.scheme = !hasScheme && local ? "http" : scheme
        guard parts.scheme != "http" || local else { throw StudioConnectionIssue.encryptedConnectionRequired }
        if let pairing, pairing.nearbyStudioID != nil || pairing.nearbyDeviceID != nil {
            guard parts.scheme == "https", StudioNearbyEndpoint.isLocalName(StudioNearbyEndpoint.canonicalHost(host)),
                  let id = pairing.nearbyStudioID, StudioNearbyEndpoint.canonicalID(id) != nil,
                  let device = pairing.nearbyDeviceID, StudioNearbyEndpoint.canonicalID(device) != nil,
                  StudioNearbyTranscript.isHex32(pairing.fingerprint),
                  StudioNearbyTranscript.isHex32(pairing.token) || StudioNearbyInvite.isInviteToken(pairing.token)
            else { throw StudioConnectionIssue.pairingCode }
        }
        parts.host = host
        parts.path = ""
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) {
            parts.port = nil
        }
        guard let url = parts.url else { throw StudioConnectionIssue.address }
        origin = url
        self.pairing = pairing
    }

    func withSavedPairing(_ saved: StudioPeerPairing?) throws -> StudioEndpoint {
        guard pairing == nil, origin.scheme == "https", let saved else { return self }
        return try StudioEndpoint(address: origin.absoluteString, pairing: saved)
    }

    func makeAPI() -> StudioAPI { StudioAPI(origin: origin, pairing: pairing) }

    func contains(_ url: URL) -> Bool {
        guard let originParts = URLComponents(url: origin, resolvingAgainstBaseURL: false),
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.user == nil, parts.password == nil
        else { return false }
        let defaultPort = originParts.scheme == "https" ? 443 : 80
        return parts.scheme?.lowercased() == originParts.scheme
            && parts.host?.lowercased() == originParts.host
            && (parts.port ?? defaultPort) == (originParts.port ?? defaultPort)
    }

    func probe(using existing: StudioAPI? = nil) async throws -> StudioIdentity {
        let api = existing ?? makeAPI()
        guard api.origin == origin else { throw StudioConnectionIssue.address }
        let health: Health = try await api.read("health")
        guard health.service == "lab-studio", health.api == 1 else { throw StudioConnectionIssue.unexpectedService }

        let demo = health.demo ?? false
        if origin.scheme == "http", !demo { throw StudioConnectionIssue.demoRequired }

        do {
            let identity: Identity = try await api.read("sync/changes")
            guard UUID(uuidString: identity.studioID) != nil else { throw StudioConnectionIssue.unexpectedService }
            if let expected = pairing?.nearbyStudioID, identity.studioID != expected || demo {
                throw StudioConnectionIssue.changedStudio
            }
            return StudioIdentity(demo: demo, studioID: identity.studioID,
                                  retrySafeObservations: health.retrySafeObservations ?? false)
        } catch let error as StudioAPIError where error.status == 404 && origin.scheme == "https" && pairing?.nearbyStudioID == nil {
            return StudioIdentity(demo: demo, studioID: nil, retrySafeObservations: false)
        }
    }

    private static func isLocalDemoHost(_ host: String) -> Bool {
        if ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host) { return true }
        if host.hasSuffix(".local") {
            return host.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
                guard let first = label.utf8.first, let last = label.utf8.last else { return false }
                func alphanumeric(_ character: UInt8) -> Bool {
                    (97...122).contains(character) || (48...57).contains(character)
                }
                return alphanumeric(first) && alphanumeric(last)
                    && label.utf8.allSatisfy { alphanumeric($0) || $0 == 45 }
            }
        }
        return isPrivateIPv4(host)
    }

    private static func isPrivateIPv4(_ host: String) -> Bool {
        let octets = host.split(separator: ".", omittingEmptySubsequences: false)
        guard octets.count == 4 else { return false }
        let bytes = octets.compactMap { octet -> UInt8? in
            guard let byte = UInt8(octet), String(byte) == octet else { return nil }
            return byte
        }
        guard bytes.count == 4 else { return false }
        switch (bytes[0], bytes[1]) {
        case (10, _), (172, 16...31), (192, 168): return true
        default: return false
        }
    }

    private struct Health: Decodable {
        let service: String
        let api: Int
        let demo: Bool?
        let retrySafeObservations: Bool?

        enum CodingKeys: String, CodingKey {
            case service, api, demo
            case retrySafeObservations = "retry_safe_observations"
        }
    }

    private struct Identity: Decodable {
        let studioID: String
        enum CodingKeys: String, CodingKey { case studioID = "studio_id" }
    }

    private struct PairingCode: Decodable {
        static let prefix = "labstudio-pair-v1:"
        let origin: String
        let fingerprint: String
        let token: String
        var pairing: StudioPeerPairing { StudioPeerPairing(fingerprint: fingerprint, token: token) }

        init(_ value: String) throws {
            let body = String(value.dropFirst(Self.prefix.count))
            guard body.utf8.count <= 1_024, let decoded = Self.decode(body),
                  let candidate = try? JSONDecoder().decode(Self.self, from: decoded),
                  candidate.fingerprint.utf8.count == 64,
                  candidate.fingerprint.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  Self.decode(candidate.token)?.count == 32 else { throw StudioConnectionIssue.pairingCode }
            self = candidate
        }

        private static func decode(_ value: String) -> Data? {
            guard !value.isEmpty, value.utf8.allSatisfy({
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
            }) else { return nil }
            let encoded = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            return Data(base64Encoded: encoded + String(repeating: "=", count: (4 - encoded.count % 4) % 4))
        }
    }
}

nonisolated struct StudioIdentity: Equatable, Sendable {
    let demo: Bool
    let studioID: String?
    let retrySafeObservations: Bool
}

nonisolated struct StudioPairingStore: Sendable {
    var read: @Sendable (URL) throws -> StudioPeerPairing?
    var write: @Sendable (URL, StudioPeerPairing) throws -> Void

    static let keychain = makeKeychain(service: "io.github.rustyameadows.LabStudio.iphone.gateway", whileLocked: false)
    static let printerStatusKeychain = makeKeychain(service: "io.github.rustyameadows.LabStudio.iphone.printer-status",
                                                    whileLocked: true)

    private static func makeKeychain(service: String, whileLocked: Bool) -> Self {
        Self(read: { origin in
            var query = item(for: origin, service: service)
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = result as? Data,
                  let pairing = try? JSONDecoder().decode(StudioPeerPairing.self, from: data) else {
                throw StudioConnectionIssue.savePairing
            }
            return pairing
        }, write: { origin, pairing in
            let item = item(for: origin, service: service)
            let value = try JSONEncoder().encode(pairing)
            var attributes = item
            attributes[kSecValueData as String] = value
            attributes[kSecAttrAccessible as String] = whileLocked
                ? kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly : kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            let added = SecItemAdd(attributes as CFDictionary, nil)
            let status = added == errSecDuplicateItem
                ? SecItemUpdate(item as CFDictionary, [kSecValueData as String: value] as CFDictionary)
                : added
            guard status == errSecSuccess else { throw StudioConnectionIssue.savePairing }
        })
    }

    private static func item(for origin: URL, service: String) -> [String: Any] {
        var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                    kSecAttrService as String: service,
                                    kSecAttrAccount as String: origin.absoluteString]
        #if os(macOS)
        query[kSecUseDataProtectionKeychain as String] = true
        #endif
        return query
    }
}
