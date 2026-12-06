import CryptoKit
import Foundation

nonisolated struct PhonePhotoKey: Hashable, Sendable {
    let studio: String
    let resource: String
    let revision: Int?

    fileprivate var filename: String {
        let identity = [studio, resource, revision.map(String.init) ?? ""].joined(separator: "\u{0}")
        let digest = SHA256.hash(data: Data(identity.utf8))
        return digest.map { String(format: "%02x", $0) }.joined() + ".jpg"
    }
}

nonisolated struct PhonePhotoCache: Sendable {
    private static let maximumPhotoBytes = 900_000
    private static let maximumPhotos = 96

    let directory: URL
    var byteBudget = 24_000_000

    func read(_ key: PhonePhotoKey) -> Data? {
        let file = location(of: key)
        guard let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              size <= Self.maximumPhotoBytes,
              let data = try? Data(contentsOf: file), Self.accepts(data) else { return nil }
        return data
    }

    func store(_ data: Data, for key: PhonePhotoKey) throws {
        guard Self.accepts(data), data.count <= byteBudget else { return }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        #if os(iOS)
        try data.write(to: location(of: key), options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: location(of: key), options: .atomic)
        #endif
        try trim(keeping: location(of: key))
    }

    func remove(_ key: PhonePhotoKey) {
        try? FileManager.default.removeItem(at: location(of: key))
    }

    static func accepts(_ data: Data) -> Bool {
        data.count <= maximumPhotoBytes && data.starts(with: [0xff, 0xd8, 0xff]) && data.suffix(2).elementsEqual([0xff, 0xd9])
    }

    private func location(of key: PhonePhotoKey) -> URL {
        directory.appending(path: key.filename)
    }

    private func trim(keeping newest: URL) throws {
        let properties: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(properties),
                                                                options: .skipsHiddenFiles)
        let photos = files.compactMap { file -> (url: URL, bytes: Int, time: Date)? in
            guard file.pathExtension == "jpg", let values = try? file.resourceValues(forKeys: properties),
                  values.isRegularFile == true, let bytes = values.fileSize else { return nil }
            return (file, bytes, values.contentModificationDate ?? .distantPast)
        }
        var bytes = photos.reduce(0) { $0 + $1.bytes }
        var count = photos.count
        for photo in photos.filter({ $0.url != newest }).sorted(by: { $0.time < $1.time }) {
            guard bytes > byteBudget || count > Self.maximumPhotos else { break }
            do {
                try FileManager.default.removeItem(at: photo.url)
                bytes -= photo.bytes
                count -= 1
            } catch {}
        }
    }
}
