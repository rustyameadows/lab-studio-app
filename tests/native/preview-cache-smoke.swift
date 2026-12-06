import Foundation

@main struct PreviewCacheSmoke {
    static func main() async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: "studio-preview-\(UUID())")
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = triangle(width: 1)
        let updated = triangle(width: 2)
        let base = key()
        let byStudio = key(studio: "studio-two")
        let byCursor = key(cursor: 8)
        let byResource = key(resource: "previews/stand")
        let byRequest = key(request: "{\"model\":2}")
        let cache = PhonePreviewCache(directory: directory)

        try await cache.store(first, for: base)
        expect(await cache.read(base), first, "base preview")
        for other in [byStudio, byCursor, byResource, byRequest] {
            expect(await cache.read(other), nil, "unrelated preview key")
            try await cache.store(updated, for: other)
            expect(await cache.read(other), updated, "separate keyed preview")
        }
        let reopened = PhonePreviewCache(directory: directory)
        expect(await reopened.read(base), first, "persisted across cache instances")
        let privateFiles = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        precondition(privateFiles.count == 5 && privateFiles.allSatisfy {
            $0.range(of: #"^[0-9a-f]{64}\.stl$"#, options: .regularExpression) != nil
        }, "Cache filenames must be opaque full hashes")

        let invalid = [Data("solid ascii\nendsolid".utf8), Data(first.dropLast()), first + Data([0]),
                       triangle(width: .nan), triangle(width: 0), oversizedSTL(using: first)]
        for data in invalid {
            try await cache.store(data, for: base)
            expect(await cache.read(base), first, "invalid overwrite")
        }

        try await checkEviction(in: directory.appending(path: "budget"), using: first)
        try await checkCount(in: directory.appending(path: "count"), using: first)
        try await checkReadValidation(in: directory.appending(path: "validation"), using: first)
        print("Preview cache isolates exact keys, persists valid binary STL, rejects malformed data, and enforces both eviction limits.")
    }

    static func key(studio: String = "studio-one", cursor: Int = 7, resource: String = "previews/palette",
                    request: String = "{\"model\":1}") -> PhonePreviewKey {
        PhonePreviewKey(studio: studio, cursor: cursor, resource: resource, request: Data(request.utf8))
    }

    static func triangle(width: Float) -> Data {
        var data = Data(repeating: 0, count: 80)
        func append(_ value: UInt32) {
            var littleEndian = value.littleEndian
            withUnsafeBytes(of: &littleEndian) { data.append(contentsOf: $0) }
        }
        append(1)
        let coordinates: [Float] = [0, 0, 1, 0, 0, 0, width, 0, 0, 0, 1, 0]
        for coordinate in coordinates { append(coordinate.bitPattern) }
        data.append(contentsOf: [0, 0])
        return data
    }

    static func expect(_ value: Data?, _ expected: Data?, _ context: String) {
        precondition(value == expected, "Wrong preview for \(context)")
    }

    static func oversizedSTL(using data: Data) -> Data {
        let faceCount = 240_000
        var littleEndian = UInt32(faceCount).littleEndian
        var oversized = data
        withUnsafeBytes(of: &littleEndian) { oversized.replaceSubrange(80..<84, with: $0) }
        oversized.count = 84 + faceCount * 50
        return oversized
    }

    static func checkEviction(in directory: URL, using data: Data) async throws {
        let cache = PhonePreviewCache(directory: directory, byteBudget: 2 * data.count)
        try await cache.store(data, for: key(cursor: 1))
        let oldest = try onlyFile(in: directory)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1)],
                                              ofItemAtPath: oldest.path)
        try await cache.store(data, for: key(cursor: 2))
        try await cache.store(triangle(width: 3), for: key(cursor: 2))
        expect(await cache.read(key(cursor: 1)), data, "updating without taking a second slot")
        try await cache.store(data, for: key(cursor: 3))
        expect(await cache.read(key(cursor: 1)), nil, "oldest entry over byte budget")
        expect(await cache.read(key(cursor: 2)), triangle(width: 3), "replacement entry")
        expect(await cache.read(key(cursor: 3)), data, "newest entry")

        let undersized = PhonePreviewCache(directory: directory, byteBudget: data.count - 1)
        try await undersized.store(data, for: key(cursor: 4))
        expect(await cache.read(key(cursor: 4)), nil, "single preview exceeding total budget")
    }

    static func checkCount(in directory: URL, using data: Data) async throws {
        let cache = PhonePreviewCache(directory: directory)
        try await cache.store(data, for: key(cursor: 0))
        let oldest = try onlyFile(in: directory)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1)],
                                              ofItemAtPath: oldest.path)
        for cursor in 1...64 { try await cache.store(data, for: key(cursor: cursor)) }
        let entries = try FileManager.default.contentsOfDirectory(atPath: directory.path)
        precondition(entries.count == 64, "The file count cannot exceed its limit")
        expect(await cache.read(key(cursor: 0)), nil, "oldest entry over file count")
        expect(await cache.read(key(cursor: 64)), data, "newest file after count eviction")
    }

    static func checkReadValidation(in directory: URL, using data: Data) async throws {
        let cache = PhonePreviewCache(directory: directory)
        try await cache.store(data, for: key())
        let file = try onlyFile(in: directory)
        try triangle(width: .infinity).write(to: file, options: .atomic)
        expect(await cache.read(key()), nil, "corrupt cached vertices")
        try oversizedSTL(using: data).write(to: file, options: .atomic)
        expect(await cache.read(key()), nil, "structurally valid oversized cache file")

        let external = directory.appending(path: "unrelated.stl")
        try data.write(to: external)
        try FileManager.default.removeItem(at: file)
        try FileManager.default.createSymbolicLink(at: file, withDestinationURL: external)
        expect(await cache.read(key()), nil, "symbolic link")
    }

    static func onlyFile(in directory: URL) throws -> URL {
        let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        precondition(files.count == 1, "Expected one fixture file")
        return files[0]
    }
}
