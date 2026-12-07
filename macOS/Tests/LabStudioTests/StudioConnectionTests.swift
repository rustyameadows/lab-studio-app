import Foundation
import Network
import Synchronization
import Testing
@testable import LabStudio

private struct StubReply: Sendable {
    let body: Data
    let status: Int
    let error: URLError?

    init(_ body: String = "{}", status: Int = 200, error: URLError? = nil) {
        self.body = Data(body.utf8)
        self.status = status
        self.error = error
    }
}

private final class StudioStubProtocol: URLProtocol, @unchecked Sendable {
    static let routes = Mutex<[Int: @Sendable (URLRequest) -> StubReply]>([:])

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url, let port = url.port,
              let handler = Self.routes.withLock({ $0[port] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        let reply = handler(request)
        if let error = reply.error {
            client?.urlProtocol(self, didFailWithError: error)
            return
        }
        let headers = ["Content-Type": "application/json"]
        let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: reply.body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class RedirectFixture: Sendable {
    private let listener: NWListener
    private let queue = DispatchQueue(label: "Lab Studio redirect test")
    private let requestCount = Mutex(0)

    init(reply: String) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { connection.cancel(); return }
            requestCount.withLock { $0 += 1 }
            connection.start(queue: queue)
            Self.respond(to: connection, reply: Data(reply.utf8))
        }
    }

    var requests: Int { requestCount.withLock { $0 } }

    func start() async throws -> URL {
        let port = try await withCheckedThrowingContinuation { (result: CheckedContinuation<UInt16, any Error>) in
            listener.stateUpdateHandler = { [listener] state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    guard let port = listener.port else { result.resume(throwing: StudioAPIError.address); return }
                    result.resume(returning: port.rawValue)
                case .failed(let error):
                    listener.stateUpdateHandler = nil
                    result.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        return try StudioAPI.loopbackAddress("127.0.0.1:\(port)")
    }

    func stop() { listener.cancel() }

    private static func respond(to connection: NWConnection, reply: Data, received: Data = Data()) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, complete, error in
            let bytes = received + (data ?? Data())
            if let end = bytes.range(of: Data("\r\n\r\n".utf8)), bytes.count - end.upperBound >= 2 {
                connection.send(content: reply, completion: .contentProcessed { _ in connection.cancel() })
            } else if complete || error != nil {
                connection.cancel()
            } else {
                respond(to: connection, reply: reply, received: bytes)
            }
        }
    }
}

@MainActor
private final class StudioHostFixture {
    private struct State {
        var id = "primary"
        var legacy = false
        var demo = false
        var online = true
        var revision = 1
        var spoolName = "Blue"
        var losesFirstReceipt = false
        var hidesFirstSnapshotAfterAcknowledgment = false
        var expectedOperations: Set<UUID> = []
        var submissions: [UUID] = []
        var droppedSnapshot = false
    }

    private final class Storage: Sendable {
        let state = Mutex(State())
    }

    let address: String
    let cache: URL
    private let port: Int
    private let storage = Storage()

    init(port: Int) {
        self.port = port
        address = "http://127.0.0.1:\(port)"
        cache = FileManager.default.temporaryDirectory.appending(path: "StudioConnectionTests-" + UUID().uuidString)
        StudioStubProtocol.routes.withLock { routes in
            routes[port] = { [storage] request in storage.state.withLock { Self.handle(request, &$0) } }
        }
    }

    deinit {
        let port = port
        StudioStubProtocol.routes.withLock { _ = $0.removeValue(forKey: port) }
        try? FileManager.default.removeItem(at: cache)
    }

    func workspace() -> StudioWorkspace {
        StudioWorkspace(cacheDirectory: cache) { url in
            let configuration = URLSessionConfiguration.ephemeral
            configuration.protocolClasses = [StudioStubProtocol.self]
            return StudioAPI(origin: url, configuration: configuration)
        }
    }

    func available(_ value: Bool) { storage.state.withLock { $0.online = value } }
    func changeHost(_ name: String, demo: Bool = false) { storage.state.withLock { $0.id = name; $0.demo = demo } }
    func legacy(_ value: Bool) { storage.state.withLock { $0.legacy = value } }
    func loseFirstReceipt() { storage.state.withLock { $0.losesFirstReceipt = true } }
    func hideNextSnapshotAfterAcknowledgment() { storage.state.withLock { $0.hidesFirstSnapshotAfterAcknowledgment = true } }
    var submissions: [UUID] { storage.state.withLock { $0.submissions } }

    private nonisolated static func handle(_ request: URLRequest, _ state: inout State) -> StubReply {
        guard state.online else { return StubReply(error: URLError(.notConnectedToInternet)) }
        if let expected = request.value(forHTTPHeaderField: "X-Lab-Studio-ID"), expected != state.id {
            return StubReply("{\"code\":\"studio_changed\",\"error\":\"Different studio\"}", status: 409)
        }
        let path = request.url?.path
        let spool = "{\"id\":1,\"version\":\(state.revision),\"name\":\"\(state.spoolName)\",\"material\":\"PLA\"}"
        switch path {
        case "/api/v1/health":
            return StubReply("{\"service\":\"lab-studio\",\"api\":1,\"demo\":\(state.demo)}")
        case "/api/v1/sync/snapshot" where !state.legacy:
            if state.hidesFirstSnapshotAfterAcknowledgment && !state.submissions.isEmpty && !state.droppedSnapshot {
                state.droppedSnapshot = true
                return StubReply("{\"error\":\"Please reconnect.\"}", status: 503)
            }
            return StubReply("""
                {"studio_id":"\(state.id)","cursor":\(state.revision),
                 "collections":{"filaments":[\(spool)]},"swatch_style":{},"stand_style":{}}
                """)
        case "/api/v1/sync/changes" where !state.legacy:
            // Cursor values can coincide after connecting a different Studio at the same address.
            return StubReply("{\"studio_id\":\"\(state.id)\",\"cursor\":\(state.revision),\"reset\":false}")
        case "/api/v1/sync/mutations" where !state.legacy:
            guard let bytes = jsonBody(request),
                  let value = try? JSONDecoder().decode(StudioMutation.self, from: bytes) else {
                return StubReply("{\"error\":\"Missing mutation\"}", status: 400)
            }
            guard value.studioID == state.id else {
                return StubReply("{\"error\":\"Different studio\"}", status: 409)
            }
            state.submissions.append(value.id)
            let inserted = state.expectedOperations.insert(value.id).inserted
            if inserted {
                state.spoolName = value.body?["name"]?.string ?? state.spoolName
                state.revision += 1
                if state.losesFirstReceipt { return StubReply(error: URLError(.networkConnectionLost)) }
            }
            return StubReply("{\"studio_id\":\"\(state.id)\",\"operation_id\":\"\(value.id)\"}")
        case "/api/v1/filaments":
            return StubReply("[\(spool)]")
        case "/api/v1/parts", "/api/v1/palettes", "/api/v1/devices", "/api/v1/preferences", "/api/v1/custom-swatches":
            return StubReply("[]")
        case "/api/v1/swatch-style", "/api/v1/stand-style":
            return StubReply("{}")
        default:
            return StubReply("{\"error\":\"No such route\"}", status: 404)
        }
    }

    private nonisolated static func jsonBody(_ request: URLRequest) -> Data? {
        if let data = request.httpBody { return data }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var bytes = [UInt8](repeating: 0, count: 4096)
        while true {
            let count = stream.read(&bytes, maxLength: bytes.count)
            if count <= 0 { return count == 0 ? data : nil }
            data.append(contentsOf: bytes.prefix(count))
        }
    }
}

@MainActor
@Test func offlineEditSurvivesADemoTemporarilyUsingTheSameAddress() async throws {
    let host = StudioHostFixture(port: 30_761)
    var workspace = host.workspace()
    await workspace.open(.connected, address: host.address)
    let spool = try #require(workspace.records("filaments").first)
    host.available(false)
    await workspace.refresh()
    try await workspace.save(collection: "filaments", record: spool, fields: ["name": .string("From the Mac")])
    let operation = try #require(workspace.pending.first)

    host.changeHost("demo", demo: true)
    host.available(true)
    await workspace.refresh(force: true)
    #expect(workspace.changedStudio)
    #expect(workspace.pending.map(\.id) == [operation.id])
    #expect(workspace.records("filaments").first?.title == "From the Mac")
    #expect(host.submissions.isEmpty)

    workspace.stop()
    workspace = host.workspace()
    await workspace.open(.connected, address: host.address, acceptReplacement: true)
    #expect(workspace.changedStudio)
    #expect(workspace.pending.map(\.id) == [operation.id])
    #expect(host.submissions.isEmpty)

    host.changeHost("primary")
    await workspace.refresh(force: true)
    #expect(workspace.online)
    #expect(workspace.pending.isEmpty)
    #expect(workspace.records("filaments").first?.title == "From the Mac")
    #expect(host.submissions == [operation.id])
}

@MainActor
@Test func aDifferentStudioWithTheSameCursorIsBlockedUntilExplicitlyOpened() async throws {
    let host = StudioHostFixture(port: 30_762)
    let workspace = host.workspace()
    await workspace.open(.connected, address: host.address)
    #expect(workspace.online)
    host.changeHost("other")
    await workspace.refresh()
    #expect(workspace.changedStudio)
    #expect(!workspace.online)
    await workspace.open(.connected, address: host.address, acceptReplacement: true)
    #expect(workspace.online)
    #expect(!workspace.changedStudio)
}

@MainActor
@Test func aDirectOperationIsPinnedBeforeTheNextRefresh() async throws {
    let host = StudioHostFixture(port: 30_768)
    let workspace = host.workspace()
    await workspace.open(.connected, address: host.address)
    let api = try #require(workspace.api)
    host.changeHost("other")
    do {
        _ = try await api.transfer("devices/1/pair", method: "POST", body: Data("{}".utf8))
        Issue.record("The replacement studio accepted an operation from the previous connection.")
    } catch StudioAPIError.studioChanged {
        #expect(host.submissions.isEmpty)
    }
}

@MainActor
@Test func aLegacyHostLoadsItsCollectionsAndCanStartOfferingSync() async throws {
    let host = StudioHostFixture(port: 30_763)
    host.legacy(true)
    let workspace = host.workspace()
    await workspace.open(.connected, address: host.address)
    #expect(workspace.online)
    #expect(!workspace.hasOfflineCopy)
    #expect(workspace.records("filaments").first?.title == "Blue")
    host.legacy(false)
    await workspace.refresh()
    #expect(workspace.hasOfflineCopy)
}

@MainActor
@Test(arguments: [true, false])
func aLostReplyOrSnapshotKeepsTheOriginalOperationID(lostReply: Bool) async throws {
    let host = StudioHostFixture(port: lostReply ? 30_764 : 30_765)
    if lostReply { host.loseFirstReceipt() }
    else { host.hideNextSnapshotAfterAcknowledgment() }
    let workspace = host.workspace()
    await workspace.open(.connected, address: host.address)
    let spool = try #require(workspace.records("filaments").first)
    try await workspace.save(collection: "filaments", record: spool, fields: ["name": .string("Sky Blue")])
    let operation = try #require(workspace.pending.first)
    #expect(workspace.conflict == nil)
    #expect(!workspace.online)
    await workspace.refresh(force: true)
    #expect(workspace.online)
    #expect(workspace.pending.isEmpty)
    #expect(workspace.conflict == nil)
    #expect(workspace.records("filaments").first?.title == "Sky Blue")
    #expect(host.submissions == [operation.id, operation.id])
}

@Test func aRedirectDoesNotForwardAnEditToAnotherEndpoint() async throws {
    let target = try RedirectFixture(reply: "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
    let destination = try await target.start()
    defer { target.stop() }
    let source = try RedirectFixture(reply: "HTTP/1.1 307 Temporary Redirect\r\nLocation: \(destination.absoluteString)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    let origin = try await source.start()
    defer { source.stop() }
    do {
        _ = try await StudioAPI(origin: origin).transfer("filaments", method: "POST", body: Data("{}".utf8))
        Issue.record("The client followed a redirect carrying a mutation.")
    } catch StudioAPIError.http(let status, _) {
        #expect(status == 307)
    }
    #expect(source.requests == 1)
    #expect(target.requests == 0)
}

@MainActor @Test func designAndSpoolUsePinnedExportsBeforeOpeningTheLocalSlicer() async throws {
    let port = 30_782
    let requests = Mutex<[URLRequest]>([])
    StudioStubProtocol.routes.withLock { routes in
        routes[port] = { request in
            requests.withLock { $0.append(request) }
            return StubReply("prepared model")
        }
    }
    defer { StudioStubProtocol.routes.withLock { _ = $0.removeValue(forKey: port) } }

    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [StudioStubProtocol.self]
    let address = try StudioAPI.loopbackAddress("127.0.0.1:\(port)")
    let api = StudioAPI(origin: address, configuration: configuration).pinned(to: "fixture-studio")
    let paths: [(StudioLocalSlicer.Route, StudioFields)] = [(.design, ["name": .string("Pawn study")]),
                                                            (.slicer, ["kind": .string("reusable-spool")])]
    for (route, fields) in paths {
        var checkedAfterExport = false
        do {
            _ = try await StudioLocalSlicer.open(api: api, route: route, request: fields) {
                checkedAfterExport = true
                return false
            }
            Issue.record("The local slicer should stay closed once the connection view changes.")
        } catch StudioAPIError.studioChanged {}
        #expect(checkedAfterExport)
    }
    let sent = requests.withLock { $0 }
    #expect(sent.map { $0.url?.path } == ["/api/v1/design/export", "/api/v1/exports/reusable-spool"])
    #expect(sent.allSatisfy { $0.httpMethod == "POST" && $0.value(forHTTPHeaderField: "X-Lab-Studio-ID") == "fixture-studio" })
    #expect(sent.allSatisfy { $0.timeoutInterval == 110 })
}
