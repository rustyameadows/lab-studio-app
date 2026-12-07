import CryptoKit
import Foundation
import Security

nonisolated enum StudioValue: Sendable, Codable, Equatable {
    case null, bool(Bool), int(Int), double(Double), string(String)
    case array([Self]), object([String: Self])

    init(from decoder: any Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() { self = .null }
        else if let decoded = try? value.decode(Bool.self) { self = .bool(decoded) }
        else if let decoded = try? value.decode(Int.self) { self = .int(decoded) }
        else if let decoded = try? value.decode(Double.self) { self = .double(decoded) }
        else if let decoded = try? value.decode(String.self) { self = .string(decoded) }
        else if let decoded = try? value.decode([Self].self) { self = .array(decoded) }
        else { self = .object(try value.decode([String: Self].self)) }
    }

    func encode(to encoder: any Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .null: try value.encodeNil()
        case .bool(let boolean): try value.encode(boolean)
        case .int(let integer): try value.encode(integer)
        case .double(let number): try value.encode(number)
        case .string(let string): try value.encode(string)
        case .array(let array): try value.encode(array)
        case .object(let object): try value.encode(object)
        }
    }

    var string: String? { if case .string(let value) = self { value } else { nil } }
    var int: Int? { if case .int(let value) = self { value } else { nil } }
    var bool: Bool? { if case .bool(let value) = self { value } else { nil } }
    var array: [Self]? { if case .array(let value) = self { value } else { nil } }
    var object: [String: Self]? { if case .object(let value) = self { value } else { nil } }
    var number: Double? {
        switch self {
        case .int(let value): Double(value)
        case .double(let value): value
        default: nil
        }
    }
}

typealias StudioFields = [String: StudioValue]

nonisolated struct StudioRecord: Identifiable, Sendable, Codable, Equatable {
    var fields: StudioFields

    init(_ fields: StudioFields) { self.fields = fields }
    init(from decoder: any Decoder) throws {
        fields = try decoder.singleValueContainer().decode(StudioFields.self)
    }
    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(fields)
    }

    var recordID: Int? { fields["id"]?.int }
    var id: String { recordID.map(String.init) ?? text("id") }
    var version: Int? { fields["version"]?.int ?? fields["revision"]?.int }
    var title: String { text("name") }
    func text(_ name: String, fallback: String = "") -> String { fields[name]?.string ?? fallback }
    func flag(_ name: String) -> Bool { fields[name]?.bool ?? false }
}

nonisolated struct StudioHealth: Decodable, Sendable {
    let service: String
    let api: Int
    let demo: Bool
}

nonisolated struct StudioSnapshot: Codable, Sendable, Equatable {
    var studioID: String
    var cursor: Int
    var collections: [String: [StudioRecord]]
    var swatchStyle: StudioFields
    var standStyle: StudioFields
    var printHistory: [String: [StudioRecord]]? = nil

    enum CodingKeys: String, CodingKey {
        case studioID = "studio_id"
        case cursor, collections
        case swatchStyle = "swatch_style"
        case standStyle = "stand_style"
        case printHistory = "print_history"
    }
}

nonisolated struct StudioChanges: Decodable, Sendable {
    let studioID: String
    let cursor: Int
    let reset: Bool

    enum CodingKeys: String, CodingKey {
        case studioID = "studio_id"
        case cursor, reset
    }
}

nonisolated struct StudioMutation: Codable, Identifiable, Sendable, Equatable {
    var id: UUID = UUID()
    let studioID: String
    let method: String
    let collection: String
    let recordID: Int?
    let baseVersion: Int?
    let body: StudioFields?
    var title: String { body?["name"]?.string ?? collection.capitalized }

    static func content(_ fields: StudioFields?) -> StudioFields? {
        fields?.filter { !["id", "version", "revision", "updated", "has_photo", "pending"].contains($0.key) }
    }

    enum CodingKeys: String, CodingKey {
        case id = "operation_id"
        case studioID = "studio_id"
        case method, collection, body
        case recordID = "record_id"
        case baseVersion = "base_version"
    }
}

nonisolated enum StudioAPIError: LocalizedError, Sendable {
    case address
    case service
    case response
    case http(Int, String)
    case retry
    case studioChanged

    var errorDescription: String? {
        switch self {
        case .address: "Enter a local Lab Studio URL, such as http://127.0.0.1:8765."
        case .service: "The address did not respond as a compatible Lab Studio service."
        case .response: "Lab Studio returned an unexpected response."
        case .http(_, let message): message
        case .retry: "Reconnect before trying this action again."
        case .studioChanged:
            #if os(iOS)
            "This address now opens a different studio. Connect to the original studio to sync the local copy and pending edits on this iPhone."
            #else
            "This address now opens a different studio. Your local copy and pending edits are still on this Mac. Connect to the original studio to sync them."
            #endif
        }
    }

    var status: Int? { if case .http(let code, _) = self { code } else { nil } }
}

nonisolated struct StudioMutationReceipt: Decodable, Sendable {
    let studioID: String
    let operationID: UUID
    let record: StudioRecord?

    enum CodingKeys: String, CodingKey {
        case studioID = "studio_id"
        case operationID = "operation_id"
        case record
    }
}

nonisolated struct StudioPeerPairing: Codable, Equatable, Sendable {
    let fingerprint: String
    let token: String
    let nearbyStudioID: String?
    let nearbyDeviceID: String?

    init(fingerprint: String, token: String, nearbyStudioID: String? = nil, nearbyDeviceID: String? = nil) {
        self.fingerprint = fingerprint
        self.token = token
        self.nearbyStudioID = nearbyStudioID
        self.nearbyDeviceID = nearbyDeviceID
    }
}

private nonisolated final class StudioSessionPolicy: NSObject, URLSessionTaskDelegate {
    private let origin: URL
    private let pairing: StudioPeerPairing?

    init(origin: URL, pairing: StudioPeerPairing?) {
        self.origin = origin
        self.pairing = pairing
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? {
        // Every Studio API operation has a canonical URL. A redirect is unexpected and may forward an edit.
        nil
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge)
        async -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard let pairing else { return (.performDefaultHandling, nil) }
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host.caseInsensitiveCompare(origin.host ?? "") == .orderedSame,
              space.port == (origin.port ?? 443),
              let trust = space.serverTrust else {
            return (.cancelAuthenticationChallenge, nil)
        }
        if pairing.nearbyStudioID != nil {
            #if os(iOS) || LAB_STUDIO_NEARBY_PHONE_TEST
            guard StudioNearbyTLS.accepts(trust, pin: pairing.fingerprint, host: space.host) else {
                return (.cancelAuthenticationChallenge, nil)
            }
            return (.useCredential, URLCredential(trust: trust))
            #else
            return (.cancelAuthenticationChallenge, nil)
            #endif
        }
        guard let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first else {
            return (.cancelAuthenticationChallenge, nil)
        }
        let bytes = SecCertificateCopyData(leaf) as Data
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        // Trust the paired certificate for this origin only. The original TLS hostname policy still applies.
        guard digest == pairing.fingerprint,
              SecTrustSetAnchorCertificates(trust, [leaf] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            return (.cancelAuthenticationChallenge, nil)
        }
        return (.useCredential, URLCredential(trust: trust))
    }
}

nonisolated struct StudioAPI: Sendable {
    let origin: URL
    private let session: URLSession
    private let studioID: String?
    private let pairing: StudioPeerPairing?

    init(origin: URL, configuration: URLSessionConfiguration = .ephemeral, pairing: StudioPeerPairing? = nil) {
        self.origin = origin
        self.pairing = origin.scheme == "https" ? pairing : nil
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 120
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        if self.pairing != nil { configuration.urlCredentialStorage = nil }
        session = URLSession(configuration: configuration,
                             delegate: StudioSessionPolicy(origin: origin, pairing: self.pairing),
                             delegateQueue: nil)
        studioID = self.pairing?.nearbyStudioID
    }

    private init(origin: URL, session: URLSession, studioID: String?, pairing: StudioPeerPairing?) {
        self.origin = origin
        self.session = session
        self.studioID = studioID
        self.pairing = pairing
    }

    func pinned(to studioID: String?) -> StudioAPI {
        StudioAPI(origin: origin, session: session, studioID: pairing?.nearbyStudioID ?? studioID, pairing: pairing)
    }

    static func loopbackAddress(_ value: String) throws -> URL {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let input = trimmed.contains("://") ? trimmed : "http://" + trimmed
        guard let parts = URLComponents(string: input),
              parts.scheme == "http",
              ["localhost", "127.0.0.1"].contains(parts.host?.lowercased() ?? ""),
              let port = parts.port, (1...65535).contains(port),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              ["", "/"].contains(parts.path),
              let url = parts.url else { throw StudioAPIError.address }
        return url
    }

    func endpoint(_ resource: String, query: [URLQueryItem] = []) -> URL {
        let base = origin.appending(path: "api/v1/" + resource)
        guard !query.isEmpty, var parts = URLComponents(url: base, resolvingAgainstBaseURL: false)
        else { return base }
        parts.queryItems = query
        return parts.url ?? base
    }

    func transfer(_ resource: String, method: String = "GET", query: [URLQueryItem] = [],
                  body: Data? = nil, timeout: TimeInterval? = nil) async throws -> (data: Data, response: HTTPURLResponse) {
        let request = makeRequest(endpoint(resource, query: query), method: method, body: body, timeout: timeout)
        let (data, response) = try await session.data(for: request)
        let http = try responseForRequest(response, request)
        guard (200...299).contains(http.statusCode) else { throw responseError(http, data: data) }
        return (data, http)
    }

    func downloadBinary(_ resource: String, body: some Encodable, timeout: TimeInterval, maximumBytes: Int) async throws -> Data {
        let request = makeRequest(endpoint(resource), method: "POST", body: try JSONEncoder().encode(body), timeout: timeout)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = timeout
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        if pairing != nil { configuration.urlCredentialStorage = nil }
        let downloadSession = URLSession(configuration: configuration,
                                         delegate: StudioSessionPolicy(origin: origin, pairing: pairing),
                                         delegateQueue: nil)
        defer { downloadSession.finishTasksAndInvalidate() }
        let (file, response) = try await downloadSession.download(for: request)
        defer { try? FileManager.default.removeItem(at: file) }
        let http = try responseForRequest(response, request)
        guard (200...299).contains(http.statusCode) else {
            let reader = try FileHandle(forReadingFrom: file)
            defer { try? reader.close() }
            throw responseError(http, data: try reader.read(upToCount: 65_536) ?? Data())
        }
        let size = try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= maximumBytes else {
            throw StudioAPIError.http(413, "This slice is too large to preview on iPhone.")
        }
        guard size > 0, http.mimeType == "application/octet-stream" else { throw StudioAPIError.response }
        try Task.checkCancellation()
        return try Data(contentsOf: file, options: .mappedIfSafe)
    }

    private func makeRequest(_ url: URL, method: String, body: Data?, timeout: TimeInterval?) -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        if let timeout { request.timeoutInterval = timeout }
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let studioID, method != "GET" || pairing?.nearbyStudioID != nil {
            request.setValue(studioID, forHTTPHeaderField: "X-Lab-Studio-ID")
        }
        if let pairing { request.setValue("Bearer " + pairing.token, forHTTPHeaderField: "Authorization") }
        return request
    }

    private func responseForRequest(_ response: URLResponse, _ request: URLRequest) throws -> HTTPURLResponse {
        guard let url = request.url else { throw StudioAPIError.response }
        guard let http = response as? HTTPURLResponse,
              http.url?.scheme == url.scheme, http.url?.host == url.host, http.url?.port == url.port,
              http.url?.path == url.path else { throw StudioAPIError.response }
        return http
    }

    private func responseError(_ response: HTTPURLResponse, data: Data) -> StudioAPIError {
        let detail = try? JSONDecoder().decode([String: String].self, from: data)
        if detail?["code"] == "studio_changed" { return .studioChanged }
        return .http(response.statusCode, detail?["error"] ?? "Studio request failed (\(response.statusCode)).")
    }

    func read<T: Decodable>(_ resource: String, as type: T.Type = T.self,
                            query: [URLQueryItem] = []) async throws -> T {
        let reply = try await transfer(resource, query: query)
        return try JSONDecoder().decode(T.self, from: reply.data)
    }

    func write<T: Decodable>(_ resource: String, method: String, body: some Encodable,
                             timeout: TimeInterval? = nil, as type: T.Type = T.self) async throws -> T {
        let reply = try await transfer(resource, method: method, body: JSONEncoder().encode(body), timeout: timeout)
        return try JSONDecoder().decode(T.self, from: reply.data)
    }

    func health() async throws -> StudioHealth {
        let health: StudioHealth = try await read("health")
        guard health.service == "lab-studio", health.api == 1 else { throw StudioAPIError.service }
        return health
    }
}
