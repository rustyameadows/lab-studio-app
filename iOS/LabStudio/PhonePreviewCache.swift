import CryptoKit
import Foundation
import simd

nonisolated struct PhonePreviewKey: Hashable, Sendable {
    let studio: String
    let cursor: Int
    let resource: String
    let request: Data

    fileprivate var filename: String {
        var hash = SHA256()
        for field in [Data(studio.utf8), Data(String(cursor).utf8), Data(resource.utf8), request] {
            // Lengths keep field boundaries distinct even when values contain separators.
            var length = UInt64(field.count).bigEndian
            withUnsafeBytes(of: &length) { hash.update(bufferPointer: $0) }
            hash.update(data: field)
        }
        return hash.finalize().map { String(format: "%02x", $0) }.joined() + ".stl"
    }
}

actor PhonePreviewCache {
    private static let maximumPreviewBytes = 12_000_000
    private static let maximumPreviews = 64
    private static let fileProperties: Set<URLResourceKey> = [
        .isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey,
    ]

    private let directory: URL
    private let byteBudget: Int

    init(directory: URL, byteBudget: Int = 48_000_000) {
        self.directory = directory
        self.byteBudget = max(0, byteBudget)
    }

    func read(_ key: PhonePreviewKey) -> Data? {
        let file = directory.appending(path: key.filename)
        let limit = min(byteBudget, Self.maximumPreviewBytes)
        guard let properties = try? file.resourceValues(forKeys: Self.fileProperties),
              properties.isRegularFile == true, properties.isSymbolicLink != true,
              let size = properties.fileSize, size >= 134, size <= limit,
              let handle = try? FileHandle(forReadingFrom: file) else { return nil }
        defer { try? handle.close() }
        guard let data = try? handle.read(upToCount: limit + 1), data.count == size,
              Self.accepts(data) else { return nil }
        return data
    }

    func store(_ data: Data, for key: PhonePreviewKey) throws {
        guard data.count <= byteBudget, Self.accepts(data) else { return }
        let file = directory.appending(path: key.filename)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        try makeRoom(for: data.count, replacing: file)
        #if os(iOS)
        try data.write(to: file, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: file, options: .atomic)
        #endif
    }

    private func makeRoom(for bytes: Int, replacing destination: URL) throws {
        let files = try FileManager.default.contentsOfDirectory(at: directory,
            includingPropertiesForKeys: Array(Self.fileProperties), options: .skipsHiddenFiles)
        let entries = files.compactMap { file -> (url: URL, bytes: Int, modified: Date)? in
            let name = file.deletingPathExtension().lastPathComponent.utf8
            guard file.lastPathComponent != destination.lastPathComponent, file.pathExtension == "stl", name.count == 64,
                  name.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                  let properties = try? file.resourceValues(forKeys: Self.fileProperties),
                  properties.isRegularFile == true, properties.isSymbolicLink != true,
                  let size = properties.fileSize else { return nil }
            return (file, size, properties.contentModificationDate ?? .distantPast)
        }.sorted { ($0.modified, $0.url.lastPathComponent) < ($1.modified, $1.url.lastPathComponent) }
        var total = entries.reduce(bytes) { $0 + $1.bytes }
        var count = entries.count + 1
        for entry in entries {
            guard total > byteBudget || count > Self.maximumPreviews else { break }
            try FileManager.default.removeItem(at: entry.url)
            total -= entry.bytes
            count -= 1
        }
    }

    private static func accepts(_ data: Data) -> Bool {
        guard data.count >= 134, data.count <= maximumPreviewBytes else { return false }
        return data.withUnsafeBytes { bytes in
            let count = Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: 80, as: UInt32.self)))
            guard bytes.count == 84 + 50 * count else { return false }
            func coordinate(at offset: Int) -> Float {
                Float(bitPattern: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self)))
            }
            func vertex(at offset: Int) -> SIMD3<Float> {
                SIMD3(coordinate(at: offset), coordinate(at: offset + 4), coordinate(at: offset + 8))
            }
            func valid(_ point: SIMD3<Float>) -> Bool {
                abs(point.x) < 1e8 && abs(point.y) < 1e8 && abs(point.z) < 1e8
            }

            var hasTriangle = false
            for index in 0..<count {
                let offset = 84 + index * 50
                let a = vertex(at: offset + 12)
                let b = vertex(at: offset + 24)
                let c = vertex(at: offset + 36)
                guard valid(a), valid(b), valid(c) else { return false }
                if !hasTriangle { hasTriangle = simd_length_squared(simd_cross(b - a, c - a)) > 1e-16 }
            }
            return hasTriangle
        }
    }
}
