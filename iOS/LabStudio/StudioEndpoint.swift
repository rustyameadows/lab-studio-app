import Foundation

nonisolated enum StudioConnectionIssue: LocalizedError {
    case address
    case encryptedConnectionRequired
    case demoRequired
    case unexpectedService
    case changedStudio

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
        }
    }
}

nonisolated struct StudioEndpoint: Equatable, Sendable {
    let origin: URL

    init(_ input: String) throws {
        let address = input.trimmingCharacters(in: .whitespacesAndNewlines)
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
        parts.host = host
        parts.path = ""
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) {
            parts.port = nil
        }
        guard let url = parts.url else { throw StudioConnectionIssue.address }
        origin = url
    }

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

    func probe() async throws -> StudioIdentity {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 6
        configuration.timeoutIntervalForResource = 8
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        let session = URLSession(configuration: configuration, delegate: StudioProbeRedirects(), delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }

        let healthURL = origin.appending(path: "api/v1/health")
        let (healthData, response) = try await session.data(from: healthURL)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url == healthURL,
              let health = try? JSONDecoder().decode(Health.self, from: healthData),
              health.service == "lab-studio", health.api == 1
        else { throw StudioConnectionIssue.unexpectedService }

        let demo = health.demo ?? false
        if origin.scheme == "http", !demo { throw StudioConnectionIssue.demoRequired }

        let identityURL = origin.appending(path: "api/v1/sync/changes")
        let (identityData, identityResponse) = try await session.data(from: identityURL)
        guard let httpIdentity = identityResponse as? HTTPURLResponse, httpIdentity.url == identityURL
        else { throw StudioConnectionIssue.unexpectedService }
        if httpIdentity.statusCode == 404, origin.scheme == "https" {
            return StudioIdentity(demo: demo, studioID: nil)
        }
        guard httpIdentity.statusCode == 200,
              let identity = try? JSONDecoder().decode(Identity.self, from: identityData),
              UUID(uuidString: identity.studioID) != nil
        else { throw StudioConnectionIssue.unexpectedService }
        return StudioIdentity(demo: demo, studioID: identity.studioID)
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
    }

    private struct Identity: Decodable {
        let studioID: String
        enum CodingKeys: String, CodingKey { case studioID = "studio_id" }
    }
}

nonisolated struct StudioIdentity: Equatable, Sendable {
    let demo: Bool
    let studioID: String?
}

private nonisolated final class StudioProbeRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest) async -> URLRequest? { nil }
}
