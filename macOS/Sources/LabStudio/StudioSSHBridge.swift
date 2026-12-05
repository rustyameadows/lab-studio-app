import Darwin
import Foundation

nonisolated struct StudioSSHProfile: Codable {
    let target: String
    let sshPort: Int
    let servicePort: Int
    let identityFile: String
    let knownHostsFile: String

    var key: String { "ssh:" + target.lowercased() + ":" + String(sshPort) + ":" + String(servicePort) }
}

@MainActor
final class StudioSSHBridge {
    private var child: Process?
    private var log: URL?
    var running: Bool { child?.isRunning == true }

    func stop() {
        if let child, child.isRunning { child.terminate() }
        child = nil
        if let log { try? FileManager.default.removeItem(at: log) }
        log = nil
    }

    func start(_ profile: StudioSSHProfile, localPort: Int? = nil) async throws -> URL {
        stop()
        guard profile.target.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*$"#,
                                   options: .regularExpression) != nil,
              (1...65535).contains(profile.sshPort), (1...65535).contains(profile.servicePort)
        else {
            throw StudioAPIError.http(0, "Enter the Linux SSH login as username@host and valid port numbers.")
        }
        let files = FileManager.default
        if !profile.identityFile.isEmpty && !files.isReadableFile(atPath: profile.identityFile) {
            throw StudioAPIError.http(0, "Lab Studio could not read the selected SSH identity.")
        }
        if !profile.knownHostsFile.isEmpty && !files.isReadableFile(atPath: profile.knownHostsFile) {
            throw StudioAPIError.http(0, "Lab Studio could not read the trusted host keys.")
        }
        let port = try localPort ?? availablePort()
        let origin = try StudioAPI.loopbackAddress("127.0.0.1:\(port)")
        let scratch = files.temporaryDirectory.appending(path: "LabStudio-SSH-" + UUID().uuidString)
        try files.createDirectory(at: scratch, withIntermediateDirectories: false,
                                  attributes: [.posixPermissions: 0o700])
        log = scratch
        let errors = scratch.appending(path: "ssh.log")
        try Data().write(to: errors)
        let output = try FileHandle(forWritingTo: errors)
        defer { try? output.close() }

        let process = Process()
        process.executableURL = URL(filePath: "/usr/bin/ssh")
        var arguments = [
            "-NT", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "ExitOnForwardFailure=yes", "-o", "ConnectTimeout=7",
            "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2",
            "-o", "ControlMaster=no", "-o", "ControlPath=none",
            "-p", String(profile.sshPort),
            "-L", "127.0.0.1:\(port):127.0.0.1:\(profile.servicePort)"
        ]
        if !profile.identityFile.isEmpty {
            arguments += ["-o", "IdentitiesOnly=yes", "-i", profile.identityFile]
        }
        if !profile.knownHostsFile.isEmpty {
            arguments += ["-o", "UserKnownHostsFile=\"\(profile.knownHostsFile.replacingOccurrences(of: "\"", with: "\\\""))\""]
        }
        process.arguments = arguments + [profile.target]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = output
        do { try process.run() }
        catch {
            stop()
            throw error
        }
        child = process
        var ready = false
        defer { if !ready && child === process { stop() } }

        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 1
        config.timeoutIntervalForResource = 1
        config.waitsForConnectivity = false
        let probe = URLSession(configuration: config)
        defer { probe.invalidateAndCancel() }
        let health = origin.appending(path: "api/v1/health")
        let deadline = ContinuousClock.now + .seconds(15)
        var incompatible = false
        while process.isRunning && ContinuousClock.now < deadline {
            try Task.checkCancellation()
            guard child === process else { throw CancellationError() }
            if let (data, response) = try? await probe.data(from: health),
               let response = response as? HTTPURLResponse {
                try Task.checkCancellation()
                guard child === process else { throw CancellationError() }
                if process.isRunning, response.url == health, response.statusCode == 200,
                   let status = try? JSONDecoder().decode(StudioHealth.self, from: data),
                   status.service == "lab-studio", status.api == 1 {
                    ready = true
                    return origin
                }
                incompatible = true
            }
            try await Task.sleep(for: .milliseconds(250))
        }
        guard child === process else { throw CancellationError() }
        let diagnostics = (try? String(contentsOf: errors, encoding: .utf8))?
            .split(separator: "\n").map(String.init) ?? []
        throw StudioAPIError.http(0, failureMessage(diagnostics, servicePort: profile.servicePort, incompatible: incompatible))
    }

    private func failureMessage(_ diagnostics: [String], servicePort: Int, incompatible: Bool) -> String {
        if let detail = diagnostics.first(where: { $0.localizedCaseInsensitiveContains("connect to host") }),
           ["no route", "network is unreachable", "operation not permitted", "timed out"]
            .contains(where: { detail.localizedCaseInsensitiveContains($0) }) {
            return "Lab Studio couldn’t reach the Linux computer over SSH. Check that it is awake and that Lab Studio has access in System Settings → Privacy & Security → Local Network. \(detail)"
        }
        if diagnostics.contains(where: { $0.localizedCaseInsensitiveContains("open failed: connect failed") }) {
            return "SSH reached the Linux computer, but Lab Studio did not respond there on port \(servicePort). Check that the studio service is running and verify its port."
        }
        if incompatible {
            return "The forwarded port responded, but it did not report a compatible Lab Studio service. Check the studio service port on Linux."
        }
        if let detail = diagnostics.last, !detail.isEmpty { return detail }
        return "The SSH tunnel did not respond in time. Check that the Linux computer is awake and that the studio service is running on port \(servicePort)."
    }

    private func availablePort() throws -> Int {
        let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard socket >= 0 else { throw StudioAPIError.service }
        defer { Darwin.close(socket) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(socket, $0, length) }
        }
        guard bound == 0 else { throw StudioAPIError.service }
        var actualLength = length
        let found = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(socket, $0, &actualLength) }
        }
        guard found == 0, address.sin_port != 0 else { throw StudioAPIError.service }
        return Int(UInt16(bigEndian: address.sin_port))
    }
}
