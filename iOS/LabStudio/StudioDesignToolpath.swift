import Foundation

nonisolated struct StudioDesignToolpath: Sendable {
    struct Layer: Decodable, Sendable {
        let z: Double
        let end: Int
        let tools: [Int]
    }

    struct Channel: Identifiable, Sendable {
        let id: Int
        let name: String
        let material: String
        let color: String
        let grams: Double?
    }

    struct Material: Decodable, Sendable {
        let volume: Double?
        let grams: Double?
    }

    struct Breakdown: Decodable, Sendable {
        let changes: Int?
        let use: [String: Material]
        let featureSeconds: [String: Double]

        private enum CodingKeys: String, CodingKey {
            case changes, use
            case featureSeconds = "feature_seconds"
        }
    }

    private struct Header: Decodable {
        struct Filament: Decodable {
            let id: Int
            let name: String?
            let material: String?
            let color: String?
            let grams: Double?
        }

        let layers: [Layer]
        let channels: [Filament]
        let bounds: [Double]
        let seconds: Double?
        let machine: String?
        let breakdown: Breakdown?
    }

    enum FormatError: LocalizedError {
        case tooLarge
        case invalidData

        var errorDescription: String? {
            switch self {
            case .tooLarge: "This slice is too large to preview on iPhone. Open the 3MF in your slicer."
            case .invalidData: "The Studio returned an unreadable slice preview."
            }
        }
    }

    static let maximumDataSize = 64 * 1024 * 1024
    private static let maximumHeaderSize = 8 * 1024 * 1024
    private static let maximumMoveCount = 1_500_000
    private static let moveStride = 9 * MemoryLayout<Float>.size

    let id = UUID()
    let layers: [Layer]
    let channels: [Channel]
    let seconds: Double?
    let machine: String?
    let breakdown: Breakdown?
    let bounds: SIMD4<Float>
    let elevation: ClosedRange<Float>
    let moveCount: Int
    private let data: Data
    private let movesOffset: Int
    private let distances: [Double]

    init(data: Data) throws {
        guard data.count <= Self.maximumDataSize else { throw FormatError.tooLarge }
        guard data.count > 4 else { throw FormatError.invalidData }

        let headerSize = data.withUnsafeBytes { Int(Self.word($0, at: 0)) }
        let start = 4 + headerSize
        guard headerSize > 0, headerSize <= Self.maximumHeaderSize, headerSize.isMultiple(of: 4),
              start < data.count, (data.count - start).isMultiple(of: Self.moveStride)
        else { throw FormatError.invalidData }
        let moveCount = (data.count - start) / Self.moveStride
        guard moveCount <= Self.maximumMoveCount else { throw FormatError.tooLarge }
        let headerRange = (data.startIndex + 4)..<(data.startIndex + start)
        guard let header = try? JSONDecoder().decode(Header.self, from: data[headerRange]),
              header.bounds.count == 4, header.bounds.allSatisfy(Self.isCoordinate),
              let first = header.layers.first, let last = header.layers.last,
              first.end >= 0, last.end == moveCount,
              (1...64).contains(header.channels.count),
              Set(header.channels.map(\.id)).count == header.channels.count,
              header.channels.allSatisfy({ (1...64).contains($0.id) }),
              Self.isEstimate(header.seconds),
              header.breakdown?.use.values.allSatisfy({
                  Self.isEstimate($0.volume) && Self.isEstimate($0.grams)
              }) ?? true,
              header.breakdown?.featureSeconds.values.allSatisfy({ Self.isEstimate($0) }) ?? true,
              (header.breakdown?.changes ?? 0) >= 0,
              header.channels.allSatisfy({ Self.isEstimate($0.grams) })
        else { throw FormatError.invalidData }

        let bounds = SIMD4(Float(header.bounds[0]), Float(header.bounds[1]),
                           Float(header.bounds[2]), Float(header.bounds[3]))
        guard bounds.x <= bounds.z, bounds.y <= bounds.w else { throw FormatError.invalidData }
        let channelIDs = Set(header.channels.map(\.id))
        var toolBits: UInt64 = 0
        for id in channelIDs { toolBits |= 1 << (id - 1) }
        var previousEnd = 0
        for layer in header.layers {
            guard Self.isCoordinate(layer.z),
                  (previousEnd...moveCount).contains(layer.end),
                  layer.tools.allSatisfy(channelIDs.contains)
            else { throw FormatError.invalidData }
            previousEnd = layer.end
        }

        var distances = [Double](repeating: 0, count: moveCount + 1)
        var low = min(0, Float(first.z)), high = max(0, Float(first.z))
        try data.withUnsafeBytes { bytes in
            for index in 0..<moveCount {
                if index.isMultiple(of: 4096) { try Task.checkCancellation() }
                let offset = start + index * Self.moveStride
                let x0 = Self.float(bytes, at: offset)
                let y0 = Self.float(bytes, at: offset + 4)
                let z0 = Self.float(bytes, at: offset + 8)
                let x1 = Self.float(bytes, at: offset + 12)
                let y1 = Self.float(bytes, at: offset + 16)
                let z1 = Self.float(bytes, at: offset + 20)
                let width = Self.float(bytes, at: offset + 24)
                let height = Self.float(bytes, at: offset + 28)
                let tool = Self.float(bytes, at: offset + 32)
                guard x0 >= bounds.x - 0.01, x0 <= bounds.z + 0.01,
                      x1 >= bounds.x - 0.01, x1 <= bounds.z + 0.01,
                      y0 >= bounds.y - 0.01, y0 <= bounds.w + 0.01,
                      y1 >= bounds.y - 0.01, y1 <= bounds.w + 0.01,
                      abs(z0) <= 10_000, abs(z1) <= 10_000,
                      width > 0, width <= 10, height > 0, height <= 10,
                      tool >= 1, tool <= 64, tool.rounded(.towardZero) == tool,
                      toolBits & (1 << (Int(tool) - 1)) != 0
                else { throw FormatError.invalidData }
                low = min(low, z0 - height, z1 - height)
                high = max(high, z0, z1)
                let dx = Double(x1 - x0), dy = Double(y1 - y0), dz = Double(z1 - z0)
                distances[index + 1] = distances[index] + (dx * dx + dy * dy + dz * dz).squareRoot()
            }
        }

        self.data = data
        self.movesOffset = start
        self.moveCount = moveCount
        self.distances = distances
        self.bounds = bounds
        self.elevation = low...high
        self.layers = header.layers
        self.channels = header.channels.map {
            let material = $0.material ?? ""
            let name = $0.name.flatMap { $0.isEmpty ? nil : $0 } ?? (material.isEmpty ? "Filament \($0.id)" : material)
            return Channel(id: $0.id, name: name, material: material,
                           color: $0.color.flatMap(Self.hexColor) ?? "#999999", grams: $0.grams)
        }
        self.seconds = header.seconds
        self.machine = header.machine
        self.breakdown = header.breakdown
    }

    func moveCount(layer: Int) -> Int {
        range(layer: layer, cumulative: false, step: nil).count
    }

    func range(layer: Int, cumulative: Bool, step: Int?) -> Range<Int> {
        let index = min(max(layer, 0), layers.count - 1)
        let start = index == 0 ? 0 : layers[index - 1].end
        let upper = start + min(max(step ?? layers[index].end - start, 0), layers[index].end - start)
        return (cumulative ? 0 : start)..<upper
    }

    func channelID(layer: Int, step: Int?) -> Int? {
        let moves = range(layer: layer, cumulative: false, step: step)
        guard let index = moves.last else { return nil }
        return withUnsafeMoves { Int(Self.float($0, at: index * Self.moveStride + 32)) }
    }

    func endpoint(layer: Int, step: Int?) -> SIMD3<Float>? {
        let moves = range(layer: layer, cumulative: false, step: step)
        guard let index = moves.last else { return nil }
        return withUnsafeMoves {
            let offset = index * Self.moveStride
            return SIMD3(Self.float($0, at: offset + 12), Self.float($0, at: offset + 16),
                         Self.float($0, at: offset + 20))
        }
    }

    func distance(after end: Int) -> Double {
        distances[min(max(end, 0), moveCount)]
    }

    func end(atDistance target: Double, between ends: ClosedRange<Int>) -> Int {
        let lower = min(max(ends.lowerBound, 0), moveCount)
        let upper = min(max(ends.upperBound, lower), moveCount)
        return Self.firstAtLeast(lower, upper) { distances[$0] >= target }
    }

    func layer(containingEnd end: Int) -> Int {
        Self.firstAtLeast(0, layers.count - 1) { layers[$0].end >= end }
    }

    func withUnsafeMoves<Result>(_ read: (UnsafeRawBufferPointer) throws -> Result) rethrows -> Result {
        try data.withUnsafeBytes { bytes in
            try read(UnsafeRawBufferPointer(rebasing: bytes[movesOffset...]))
        }
    }

    private static func firstAtLeast(_ start: Int, _ finish: Int, matches: (Int) -> Bool) -> Int {
        var lower = start, upper = finish
        while lower < upper {
            let middle = lower + (upper - lower) / 2
            if matches(middle) { upper = middle }
            else { lower = middle + 1 }
        }
        return lower
    }

    private static func isCoordinate(_ value: Double) -> Bool { abs(value) <= 10_000 }

    private static func isEstimate(_ value: Double?) -> Bool {
        value.map { $0.isFinite && $0 >= 0 } ?? true
    }

    private static func hexColor(_ value: String) -> String? {
        guard value.utf8.count == 7, value.hasPrefix("#"), UInt32(value.dropFirst(), radix: 16) != nil else {
            return nil
        }
        return value
    }

    private static func word(_ data: UnsafeRawBufferPointer, at offset: Int) -> UInt32 {
        UInt32(littleEndian: data.loadUnaligned(fromByteOffset: offset, as: UInt32.self))
    }

    private static func float(_ data: UnsafeRawBufferPointer, at offset: Int) -> Float {
        Float(bitPattern: word(data, at: offset))
    }
}
