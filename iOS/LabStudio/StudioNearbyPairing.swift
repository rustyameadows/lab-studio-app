import CryptoKit
import Foundation
import Observation
import Security

nonisolated struct StudioNearbyEndpoint: Codable, Equatable, Sendable {
    let name: String
    let studioID: String
    let origin: URL

    static func resolved(name: String, studioID: String, host: String, port: Int) -> Self? {
        let host = canonicalHost(host)
        guard (1...65535).contains(port), canonicalID(studioID) != nil, isLocalName(host) else { return nil }
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = host
        parts.port = port
        guard let origin = parts.url else { return nil }
        return Self(name: name, studioID: studioID, origin: origin)
    }

    static func canonicalID(_ id: String) -> String? {
        guard let value = UUID(uuidString: id)?.uuidString.lowercased(), value == id else { return nil }
        return value
    }

    static func canonicalHost(_ host: String) -> String {
        let value = host.lowercased()
        return value.hasSuffix(".") ? String(value.dropLast()) : value
    }

    static func isLocalName(_ host: String) -> Bool {
        if host.hasSuffix(".local"), host.utf8.count <= 253 {
            let labels = host.split(separator: ".", omittingEmptySubsequences: false)
            return labels.allSatisfy { label in
                (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" &&
                    label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
            }
        }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let bytes = parts.compactMap { item -> UInt8? in
            guard item.utf8.allSatisfy({ (48...57).contains($0) }), let value = UInt8(item),
                  String(value) == item else { return nil }
            return value
        }
        guard parts.count == 4, bytes.count == 4 else { return false }
        return bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1])) ||
            (bytes[0] == 192 && bytes[1] == 168) || (bytes[0] == 169 && bytes[1] == 254)
    }
}

nonisolated struct StudioNearbyGrant: Codable, Equatable, Sendable {
    let endpoint: StudioNearbyEndpoint
    let deviceID: String
    let pin: String
    let accessToken: String
}

nonisolated enum StudioNearbyTLS {
    static func pin(for trust: SecTrust) -> String? {
        guard SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              let leaf = leaf(in: trust), let key = SecCertificateCopyKey(leaf),
              let attributes = SecKeyCopyAttributes(key) as? [CFString: Any],
              attributes[kSecAttrKeyType] as? String == (kSecAttrKeyTypeECSECPrimeRandom as String),
              attributes[kSecAttrKeySizeInBits] as? Int == 256,
              let bytes = SecKeyCopyExternalRepresentation(key, nil) as Data?,
              bytes.count == 65, bytes.first == 0x04 else { return nil }
        return p256Pin(forUncompressedKey: bytes)
    }

    // Security exports the X9.63 point. Linux pins the RFC 5480 SubjectPublicKeyInfo.
    static func p256Pin(forUncompressedKey key: Data) -> String? {
        guard key.count == 65, key.first == 0x04 else { return nil }
        let prefix: [UInt8] = [
            0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
            0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00
        ]
        return StudioNearbyTranscript.hex(SHA256.hash(data: Data(prefix) + key))
    }

    static func accepts(_ trust: SecTrust, pin: String, host: String? = nil) -> Bool {
        guard Self.pin(for: trust) == pin, let leaf = leaf(in: trust), anchor(trust, to: leaf) else { return false }
        // Keep the caller's SSL hostname policy and certificate checks.
        if SecTrustEvaluateWithError(trust, nil) { return true }

        // Early Linux gateways issued pinned P-256 leaves with one SAN extension
        // and no EKU. The failing SSL policy's error can differ across Apple
        // platforms. Match the complete legacy profile before checking its name,
        // date, and anchored X.509 trust.
        guard let host else { return false }
        let verifyTime = SecTrustGetVerifyTime(trust)
        let date = verifyTime == 0 ? Date() : Date(timeIntervalSinceReferenceDate: verifyTime)
        guard StudioNearbyLegacyLeaf.matches(leaf, host: host, date: date) else { return false }
        var basic: SecTrust?
        guard SecTrustCreateWithCertificates(leaf, SecPolicyCreateBasicX509(), &basic) == errSecSuccess,
              let basic, anchor(basic, to: leaf),
              SecTrustSetVerifyDate(basic, date as CFDate) == errSecSuccess,
              SecTrustEvaluateWithError(basic, nil) else { return false }
        // The delegate supplies the original challenge object to URLSession.
        // Give it the evaluated policy only after the independent pin, SAN,
        // validity and exact-leaf checks above have succeeded.
        guard SecTrustSetPolicies(trust, SecPolicyCreateBasicX509()) == errSecSuccess,
              SecTrustSetVerifyDate(trust, date as CFDate) == errSecSuccess else { return false }
        return SecTrustEvaluateWithError(trust, nil)
    }

    private static func anchor(_ trust: SecTrust, to leaf: SecCertificate) -> Bool {
        SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess &&
            SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess &&
            SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess
    }

    private static func leaf(in trust: SecTrust) -> SecCertificate? {
        (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
    }
}

private nonisolated enum StudioNearbyLegacyLeaf {
    static func matches(_ certificate: SecCertificate, host: String, date: Date) -> Bool {
        let host = StudioNearbyEndpoint.canonicalHost(host)
        guard StudioNearbyEndpoint.isLocalName(host),
              let issuer = SecCertificateCopyNormalizedIssuerSequence(certificate) as Data?,
              let subject = SecCertificateCopyNormalizedSubjectSequence(certificate) as Data?,
              issuer == subject else { return false }
        let der = SecCertificateCopyData(certificate) as Data
        guard der.count <= 8 * 1024 else { return false }
        var root = DER(Array(der))
        guard var envelope = root.take(0x30), root.isEmpty, var body = envelope.take(0x30),
              let version = body.take(0xa0), version.value.elementsEqual([0x02, 0x01, 0x02]),
              body.take(0x02) != nil, let signature = body.take(0x30),
              signature.value.elementsEqual([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]),
              let outerSignature = envelope.take(0x30), outerSignature.value.elementsEqual(signature.value),
              body.take(0x30) != nil,
              var validity = body.take(0x30), body.take(0x30) != nil, body.take(0x30) != nil,
              var extensions = body.take(0xa3), body.isEmpty,
              let first = validity.take(0x17).flatMap(utcTime), let last = validity.take(0x17).flatMap(utcTime),
              validity.isEmpty, first <= date, date <= last else { return false }

        // The original generator emitted exactly one, noncritical SAN
        // extension. An explicit EKU (including a bad one) can never match.
        guard var list = extensions.take(0x30), extensions.isEmpty,
              var entry = list.take(0x30), list.isEmpty,
              let oid = entry.take(0x06), oid.value.elementsEqual([0x55, 0x1d, 0x11]),
              var wrapped = entry.take(0x04), entry.isEmpty,
              var names = wrapped.take(0x30), wrapped.isEmpty,
              let dns = names.take(0x82), let ip = names.take(0x87), ip.value.count == 4,
              names.isEmpty, let name = String(bytes: dns.value, encoding: .ascii),
              StudioNearbyEndpoint.isLocalName(name), name.hasSuffix(".local") else { return false }
        return host == name || host == ip.value.map(String.init).joined(separator: ".")
    }

    private static func utcTime(_ field: DER) -> Date? {
        let bytes = Array(field.value)
        guard bytes.count == 13, bytes.last == 0x5a,
              bytes.prefix(12).allSatisfy({ (48...57).contains($0) }) else { return nil }
        func number(_ at: Int) -> Int { Int(bytes[at] - 48) * 10 + Int(bytes[at + 1] - 48) }
        let shortYear = number(0)
        let components = DateComponents(year: shortYear + (shortYear < 50 ? 2000 : 1900),
                                        month: number(2), day: number(4), hour: number(6),
                                        minute: number(8), second: number(10))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        guard let date = calendar.date(from: components) else { return nil }
        let checked = calendar.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        guard checked.year == components.year, checked.month == components.month, checked.day == components.day,
              checked.hour == components.hour, checked.minute == components.minute, checked.second == components.second else { return nil }
        return date
    }

    private struct DER {
        private let bytes: [UInt8]
        private var offset: Int
        private let end: Int
        var isEmpty: Bool { offset == end }
        var value: ArraySlice<UInt8> { bytes[offset..<end] }

        init(_ bytes: [UInt8]) {
            self.init(bytes, offset: 0, end: bytes.count)
        }

        private init(_ bytes: [UInt8], offset: Int, end: Int) {
            self.bytes = bytes
            self.offset = offset
            self.end = end
        }

        mutating func take(_ tag: UInt8) -> DER? {
            guard end - offset >= 2, bytes[offset] == tag else { return nil }
            let first = bytes[offset + 1]
            offset += 2
            var count = Int(first)
            if first & 0x80 != 0 {
                let octets = Int(first & 0x7f)
                guard (1...2).contains(octets), end - offset >= octets, bytes[offset] != 0 else { return nil }
                count = bytes[offset..<(offset + octets)].reduce(0) { ($0 << 8) | Int($1) }
                guard count >= 128 else { return nil }
                offset += octets
            }
            guard count <= end - offset else { return nil }
            let start = offset
            offset += count
            return DER(bytes, offset: start, end: offset)
        }
    }
}

nonisolated enum StudioNearbyTranscript {
    static func hash(_ label: String, _ fields: [String]) -> SHA256.Digest {
        SHA256.hash(data: Data((["LabStudio-Pair-v1", label] + fields).joined(separator: "\0").utf8))
    }

    static func hex(_ bytes: some Sequence<UInt8>) -> String {
        let digits = Array("0123456789abcdef".utf8)
        return String(decoding: bytes.flatMap { [digits[Int($0 >> 4)], digits[Int($0 & 15)]] }, as: UTF8.self)
    }

    static func isHex32(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func code(studioID: String, pin: String, session: String, name: String, commitment: String,
                     hostNonce: String, clientNonce: String) -> String {
        let bits = hash("compare", [studioID, pin, session, name, commitment, hostNonce, clientNonce])
        let number = bits.prefix(8).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) } % 100_000
        let decimal = String(number)
        return String(repeating: "0", count: 5 - decimal.count) + decimal
    }
}

@MainActor
@Observable
final class StudioNearbyDiscovery: NSObject, @preconcurrency NetServiceBrowserDelegate, @preconcurrency NetServiceDelegate {
    private(set) var endpoints: [StudioNearbyEndpoint] = []
    private(set) var status: String?
    @ObservationIgnored private var browser: NetServiceBrowser?
    @ObservationIgnored private var services: [ServiceKey: NetService] = [:]
    @ObservationIgnored private var resolved: [ServiceKey: StudioNearbyEndpoint] = [:]
    @ObservationIgnored private var emptyNotice: Task<Void, Never>?

    private struct ServiceKey: Hashable {
        let name: String
        let type: String
        let domain: String

        init(_ service: NetService) {
            name = service.name
            type = service.type
            domain = service.domain
        }
    }

    func start() {
        guard browser == nil else { return }
        let instance = NetServiceBrowser()
        browser = instance
        instance.delegate = self
        instance.schedule(in: .main, forMode: .common)
        status = "Looking for nearby Studios…"
        instance.searchForServices(ofType: "_labstudio._tcp.", inDomain: "local.")
        emptyNotice = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(5)) }
            catch { return }
            guard let self, self.browser != nil, self.endpoints.isEmpty else { return }
            self.status = "No nearby Studios found. Enable Allow nearby devices on Linux and check that both devices are on the same network."
        }
    }

    func stop() {
        emptyNotice?.cancel()
        emptyNotice = nil
        if let browser {
            browser.delegate = nil
            browser.stop()
            browser.remove(from: .main, forMode: .common)
            self.browser = nil
        }
        for service in services.values { close(service) }
        services.removeAll()
        resolved.removeAll()
        endpoints = []
        status = nil
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        let key = ServiceKey(service)
        guard browser === self.browser, services[key] == nil, services.count < 64 else { return }
        services[key] = service
        service.delegate = self
        service.schedule(in: .main, forMode: .common)
        service.resolve(withTimeout: 8)
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        guard browser === self.browser else { return }
        let key = ServiceKey(service)
        if let active = services.removeValue(forKey: key) { close(active) }
        resolved.removeValue(forKey: key)
        publish()
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        guard browser === self.browser else { return }
        stop()
        status = "Couldn’t discover nearby Studios. Check Local Network access for Lab Studio in System Settings and try again."
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        guard services[ServiceKey(sender)] === sender else { return }
        resolve(sender, txt: sender.txtRecordData())
        sender.startMonitoring()
    }

    func netService(_ sender: NetService, didUpdateTXTRecord data: Data) {
        guard services[ServiceKey(sender)] === sender else { return }
        resolve(sender, txt: data)
    }

    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        let key = ServiceKey(sender)
        guard services[key] === sender else { return }
        services.removeValue(forKey: key)
        resolved.removeValue(forKey: key)
        close(sender)
        publish()
    }

    private func resolve(_ service: NetService, txt: Data?) {
        let key = ServiceKey(service)
        let endpoint: StudioNearbyEndpoint? = {
            guard let txt, let host = service.hostName,
                  let identity = NetService.dictionary(fromTXTRecord: txt)["id"],
                  let id = String(data: identity, encoding: .utf8) else { return nil }
            return StudioNearbyEndpoint.resolved(name: service.name, studioID: id, host: host, port: service.port)
        }()
        resolved[key] = endpoint
        publish()
    }

    private func close(_ service: NetService) {
        service.delegate = nil
        service.stopMonitoring()
        service.stop()
        service.remove(from: .main, forMode: .common)
    }

    private func publish() {
        let sorted = resolved.values.sorted {
            if $0.name == $1.name { return $0.origin.absoluteString < $1.origin.absoluteString }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        var seen: [String: Set<URL>] = [:]
        endpoints = sorted.filter { seen[$0.studioID, default: []].insert($0.origin).inserted }
        if !endpoints.isEmpty { status = nil }
        else if status == nil { status = "Looking for nearby Studios…" }
    }
}

nonisolated enum StudioNearbyPairingError: LocalizedError {
    case endpoint, deviceName, randomness, certificate, response, codeMismatch, busy, expired, wait, service
    case invite, inviteExpired, inviteHostTimedOut, inviteRedemptionTimedOut

    var errorDescription: String? {
        switch self {
        case .endpoint: "Select a valid nearby Studio."
        case .deviceName: "Enter a device name of up to 100 printable characters."
        case .randomness: "Couldn’t start a private pairing request. Try again."
        case .certificate: "The Studio’s TLS identity couldn’t be verified. Select the Studio again."
        case .response: "The Studio returned an unexpected pairing response."
        case .codeMismatch: "The devices couldn’t verify this pairing request. Start again on Linux."
        case .busy: "A different request is pairing. Reopen Pair a device on Linux, then try again."
        case .expired: "Open Pair a device on the Studio host to start a new three-minute request."
        case .wait: "Wait one minute before pairing again."
        case .service: "The nearby Studio is unavailable. Check sharing on the Studio host and try again."
        case .invite: "Scan or paste the complete invite from the Studio host."
        case .inviteExpired: "This invite has expired or was already used. Create a new invite on the Studio host."
        case .inviteHostTimedOut: "The iPhone couldn’t reach the Studio. Check that both devices are on the same Wi-Fi network and that Lab Studio has Local Network access."
        case .inviteRedemptionTimedOut: "The Studio answered, but the invite request timed out. Generate a fresh invite on Linux or pair from Nearby."
        }
    }
}

nonisolated struct StudioNearbyInvite: Sendable {
    let endpoint: StudioNearbyEndpoint
    let expiresAt: Date
    private let pin: String
    private let token: String

    init(_ url: URL) throws {
        guard let link = URLComponents(url: url, resolvingAgainstBaseURL: false),
              link.scheme?.lowercased() == "labstudio", link.host?.lowercased() == "pair",
              link.path.isEmpty, link.port == nil, link.user == nil, link.password == nil, link.query == nil,
              let encoded = link.percentEncodedFragment, encoded.utf8.count <= 4096,
              let data = Self.decodeURLBase64(encoded),
              let payload = try? JSONDecoder().decode(InvitePayload.self, from: data), payload.version == 1,
              StudioNearbyTranscript.isHex32(payload.pin), Self.isInviteToken(payload.token),
              let expiry = try? Date.ISO8601FormatStyle().parse(payload.expiry),
              let address = URLComponents(string: payload.origin), address.scheme == "https",
              let host = address.host, let port = address.port, address.user == nil, address.password == nil,
              address.path.isEmpty, address.query == nil, address.fragment == nil,
              let name = try? StudioNearbyName.validated(payload.name),
              let endpoint = StudioNearbyEndpoint.resolved(name: name, studioID: payload.studioID, host: host, port: port)
        else { throw StudioNearbyPairingError.invite }
        self.endpoint = endpoint
        expiresAt = expiry
        pin = payload.pin
        token = payload.token
    }

    func redeem(deviceName: String, discovered: StudioNearbyEndpoint? = nil) async throws -> StudioNearbyGrant {
        guard Date() < expiresAt else { throw StudioNearbyPairingError.inviteExpired }
        let name = try StudioNearbyName.validated(deviceName)
        try Task.checkCancellation()
        let (selected, transport) = try await verifyHost(discovered: discovered)
        guard Date() < expiresAt else { throw StudioNearbyPairingError.inviteExpired }
        let reply: (status: Int, body: Data)
        do { reply = try await transport.redeem(fields: ["invite_token": token, "device_name": name]) }
        catch let error as URLError where error.code == .timedOut { throw StudioNearbyPairingError.inviteRedemptionTimedOut }
        try Task.checkCancellation()
        guard reply.status == 201 else {
            switch reply.status {
            case 401, 410: throw StudioNearbyPairingError.inviteExpired
            case 429: throw StudioNearbyPairingError.wait
            case 500...599: throw StudioNearbyPairingError.service
            default: throw StudioNearbyPairingError.response
            }
        }
        let grant = try JSONDecoder().decode(StudioNearbyGrantReply.self, from: reply.body)
        guard grant.studioID == endpoint.studioID, StudioNearbyEndpoint.canonicalID(grant.deviceID) != nil,
              Self.isInviteToken(grant.accessToken) else { throw StudioNearbyPairingError.response }
        return StudioNearbyGrant(endpoint: selected, deviceID: grant.deviceID, pin: pin, accessToken: grant.accessToken)
    }

    private func verifyHost(discovered: StudioNearbyEndpoint?) async throws
        -> (StudioNearbyEndpoint, StudioNearbyPairingTransport) {
        if let discovered, discovered.studioID == endpoint.studioID,
           discovered.origin.port == endpoint.origin.port,
           discovered.origin.scheme == "https", discovered.origin.host()?.hasSuffix(".local") == true,
           discovered.origin != endpoint.origin {
            let nearby = StudioNearbyPairingTransport(origin: discovered.origin, pin: pin)
            do {
                _ = try await nearby.discoverPin()
                return (discovered, nearby)
            } catch {
                try Task.checkCancellation()
                // The signed invite stays usable when the Bonjour route does not respond.
            }
        }
        let direct = StudioNearbyPairingTransport(origin: endpoint.origin, pin: pin)
        do { _ = try await direct.discoverPin() }
        catch let error as URLError where error.code == .timedOut { throw StudioNearbyPairingError.inviteHostTimedOut }
        return (endpoint, direct)
    }

    static func isInviteToken(_ token: String) -> Bool { token.utf8.count == 43 && decodeURLBase64(token)?.count == 32 }

    private static func decodeURLBase64(_ encoded: String) -> Data? {
        guard !encoded.isEmpty, encoded.utf8.allSatisfy({
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 || $0 == 95
        }) else { return nil }
        let value = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        return Data(base64Encoded: value + String(repeating: "=", count: (4 - value.utf8.count % 4) % 4))
    }

    private struct InvitePayload: Decodable {
        let version: Int
        let studioID: String
        let name: String
        let origin: String
        let pin: String
        let token: String
        let expiry: String

        enum CodingKeys: String, CodingKey {
            case version = "v"
            case studioID = "studio_id"
            case name = "studio_name"
            case origin
            case pin = "tls_spki_sha256"
            case token = "invite_token"
            case expiry = "expires_at"
        }
    }
}

private nonisolated enum StudioNearbyName {
    static func validated(_ deviceName: String) throws -> String {
        let name = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...100).contains(name.unicodeScalars.count), name.unicodeScalars.allSatisfy({ scalar in
            scalar.value == 0x20 || ![.control, .format, .privateUse, .unassigned,
                                     .lineSeparator, .paragraphSeparator, .spaceSeparator].contains(scalar.properties.generalCategory)
        }) else { throw StudioNearbyPairingError.deviceName }
        return name
    }
}

private nonisolated struct StudioNearbyGrantReply: Decodable {
    let studioID: String
    let deviceID: String
    let accessToken: String
    enum CodingKeys: String, CodingKey {
        case studioID = "studio_id"
        case deviceID = "device_id"
        case accessToken = "access_token"
    }
}

nonisolated struct StudioNearbyAttempt: Sendable {
    let code: String
    private let endpoint: StudioNearbyEndpoint
    private let session: String
    private let pin: String
    private let verifier: String
    private let deadline: ContinuousClock.Instant
    private let transport: StudioNearbyPairingTransport

    static func open(_ endpoint: StudioNearbyEndpoint, deviceName: String) async throws -> Self {
        guard let host = endpoint.origin.host(), let port = endpoint.origin.port,
              StudioNearbyEndpoint.resolved(name: endpoint.name, studioID: endpoint.studioID, host: host, port: port)?.origin == endpoint.origin
        else { throw StudioNearbyPairingError.endpoint }
        let name = try StudioNearbyName.validated(deviceName)
        let transport = StudioNearbyPairingTransport(origin: endpoint.origin)
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(180))
        let nonce = try random32()
        let verifier = try random32()
        let pin = try await transport.discoverPin()
        let challenge = StudioNearbyTranscript.hex(StudioNearbyTranscript.hash("claim", [verifier]))
        let commitment = StudioNearbyTranscript.hex(StudioNearbyTranscript.hash("commit",
            [endpoint.studioID, pin, name, nonce, challenge]))
        try Task.checkCancellation()
        let started = try await transport.post("start", fields: [
            "studio_id": endpoint.studioID, "device_name": name, "commitment": commitment
        ])
        guard started.status == 200 else { throw outcome(started.status) }
        let reply = try JSONDecoder().decode(StartReply.self, from: started.body)
        guard reply.studioID == endpoint.studioID, StudioNearbyEndpoint.canonicalID(reply.session) != nil,
              StudioNearbyTranscript.isHex32(reply.hostNonce) else { throw StudioNearbyPairingError.response }
        try Task.checkCancellation()
        let revealed = try await transport.post("reveal", fields: [
            "session": reply.session, "client_nonce": nonce, "challenge": challenge
        ])
        guard revealed.status == 200 else { throw outcome(revealed.status) }
        guard try JSONDecoder().decode(StateReply.self, from: revealed.body).state == "compare" else {
            throw StudioNearbyPairingError.response
        }
        try Task.checkCancellation()
        let visible = StudioNearbyTranscript.code(studioID: endpoint.studioID, pin: pin, session: reply.session, name: name,
                                                   commitment: commitment, hostNonce: reply.hostNonce, clientNonce: nonce)
        return Self(code: visible, endpoint: endpoint, session: reply.session, pin: pin,
                    verifier: verifier, deadline: deadline, transport: transport)
    }

    // The caller invokes this only after the person on this Mac approves the displayed code.
    func confirm() async throws -> StudioNearbyGrant {
        let clock = ContinuousClock()
        while clock.now < deadline {
            try Task.checkCancellation()
            let result = try await transport.post("confirm", fields: ["session": session, "verifier": verifier])
            try Task.checkCancellation()
            if result.status == 202 {
                guard try JSONDecoder().decode(StateReply.self, from: result.body).state == "waiting_for_linux" else {
                    throw StudioNearbyPairingError.response
                }
                try await clock.sleep(until: min(deadline, clock.now.advanced(by: .seconds(1))))
                continue
            }
            guard result.status == 201 else { throw Self.outcome(result.status) }
            let reply = try JSONDecoder().decode(StudioNearbyGrantReply.self, from: result.body)
            let expected = StudioNearbyTranscript.hex(StudioNearbyTranscript.hash("access", [verifier]))
            guard reply.studioID == endpoint.studioID, StudioNearbyEndpoint.canonicalID(reply.deviceID) != nil,
                  reply.accessToken == expected else { throw StudioNearbyPairingError.response }
            return StudioNearbyGrant(endpoint: endpoint, deviceID: reply.deviceID, pin: pin, accessToken: reply.accessToken)
        }
        throw StudioNearbyPairingError.expired
    }

    private static func random32() throws -> String {
        var random = [UInt8](repeating: 0, count: 32)
        let status = random.withUnsafeMutableBytes { bytes in
            SecRandomCopyBytes(kSecRandomDefault, bytes.count, bytes.baseAddress!)
        }
        guard status == errSecSuccess else { throw StudioNearbyPairingError.randomness }
        return StudioNearbyTranscript.hex(random)
    }

    private static func outcome(_ status: Int) -> StudioNearbyPairingError {
        switch status {
        case 401, 410: .expired
        case 403: .codeMismatch
        case 409: .busy
        case 429: .wait
        case 500...599: .service
        default: .response
        }
    }

    private struct StartReply: Decodable {
        let studioID: String
        let session: String
        let hostNonce: String
        enum CodingKeys: String, CodingKey {
            case studioID = "studio_id"
            case session
            case hostNonce = "host_nonce"
        }
    }

    private struct StateReply: Decodable { let state: String }

}

private nonisolated final class StudioNearbyPairingTransport: Sendable {
    private let origin: URL
    private let delegate: StudioNearbyPairingDelegate
    private let session: URLSession

    init(origin: URL, pin: String? = nil) {
        self.origin = origin
        let delegate = StudioNearbyPairingDelegate(origin: origin, pin: pin)
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 8
        config.timeoutIntervalForResource = 12
        self.delegate = delegate
        session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func discoverPin() async throws -> String {
        // The gateway serves no unauthenticated workspace. This pairing-only
        // probe makes URLSession negotiate TLS before any commitment is sent.
        _ = try await transfer("compare/start", fields: nil)
        guard let pin = delegate.observedPin else { throw StudioNearbyPairingError.certificate }
        return pin
    }

    func post(_ step: String, fields: [String: String]) async throws -> (status: Int, body: Data) {
        guard delegate.observedPin != nil else { throw StudioNearbyPairingError.certificate }
        return try await transfer("compare/" + step, fields: fields)
    }

    func redeem(fields: [String: String]) async throws -> (status: Int, body: Data) {
        guard delegate.observedPin != nil else { throw StudioNearbyPairingError.certificate }
        return try await transfer("redeem", fields: fields)
    }

    private func transfer(_ step: String, fields: [String: String]?) async throws -> (status: Int, body: Data) {
        let url = origin.appending(path: "api/v1/pairing/" + step)
        var request = URLRequest(url: url)
        if let fields {
            request.httpMethod = "POST"
            request.httpBody = try JSONEncoder().encode(fields)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        do {
            // Supply the task delegate explicitly so the streaming request reaches
            // the pinned TLS challenge handler before sending pairing messages.
            let (stream, response) = try await session.bytes(for: request, delegate: delegate)
            try Task.checkCancellation()
            let maximum = 8 * 1024
            guard let http = response as? HTTPURLResponse, http.url == url,
                  http.expectedContentLength <= Int64(maximum) else {
                throw StudioNearbyPairingError.response
            }
            var body = Data()
            for try await byte in stream {
                guard body.count < maximum else { throw StudioNearbyPairingError.response }
                body.append(byte)
            }
            try Task.checkCancellation()
            return (http.statusCode, body)
        } catch {
            if Task.isCancelled { throw CancellationError() }
            if delegate.rejectedTrust { throw StudioNearbyPairingError.certificate }
            throw error
        }
    }
}

private nonisolated final class StudioNearbyPairingDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate, @unchecked Sendable {
    private let host: String?
    private let port: Int?
    private let lock = NSLock()
    private var trustState: TrustState

    private struct TrustState {
        var pin: String?
        var verified = false
        var rejected = false
    }

    var observedPin: String? { withTrustState { $0.verified ? $0.pin : nil } }
    var rejectedTrust: Bool { withTrustState { $0.rejected } }
    private var expectedPin: String? { withTrustState { $0.pin } }

    init(origin: URL, pin: String?) {
        host = origin.host().map(StudioNearbyEndpoint.canonicalHost)
        port = origin.port
        trustState = TrustState(pin: pin)
    }

    private func withTrustState<T>(_ read: (inout TrustState) -> T) -> T {
        lock.withLock { read(&trustState) }
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge) async
        -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              StudioNearbyEndpoint.canonicalHost(space.host) == host, space.port == port,
              let trust = space.serverTrust, let actualPin = StudioNearbyTLS.pin(for: trust),
              StudioNearbyTLS.accepts(trust, pin: expectedPin ?? actualPin, host: space.host) else {
            withTrustState { $0.rejected = true }
            return (.cancelAuthenticationChallenge, nil)
        }
        let proceed = withTrustState { state in
            guard !state.rejected, state.pin == nil || state.pin == actualPin else {
                state.rejected = true
                return false
            }
            state.pin = actualPin
            state.verified = true
            return true
        }
        return proceed ? (.useCredential, URLCredential(trust: trust)) : (.cancelAuthenticationChallenge, nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}
