import Foundation

@main private struct DesignToolpathSmoke {
    static func main() throws {
        let data = try fixture()
        let path = try StudioDesignToolpath(data: data)
        precondition(path.machine == "P2S" && path.seconds == 120 && path.moveCount == 3)
        precondition(path.layers.count == 3 && path.channels.map(\.name) == ["Mint", "Blue"])
        precondition(path.breakdown?.use["purge"]?.grams == 0.4 && path.breakdown?.use["tower"]?.grams == 0.6)
        precondition(path.range(layer: 1, cumulative: false, step: nil).isEmpty)
        precondition(path.range(layer: 2, cumulative: false, step: 1) == 1..<2)
        precondition(path.range(layer: 2, cumulative: true, step: 1) == 0..<2)
        precondition(path.channelID(layer: 2, step: 1) == 2 && path.channelID(layer: 2, step: 2) == 1)
        precondition(path.endpoint(layer: 2, step: 1) == SIMD3<Float>(3, 0, 0.6))
        precondition(path.distance(after: 3) == 6)
        precondition(path.end(atDistance: 2, between: 0...3) == 2 && path.layer(containingEnd: 2) == 2)

        try reject(Data(data.dropLast()))
        try reject(fixture(width: .nan))
        try reject(fixture(tool: 9))
        try reject(fixture(secondLayerEnd: -1))
        print("Validated toolpaths, estimates, layer ranges, playback distance and malformed payloads.")
    }

    private static func reject(_ data: Data) throws {
        do {
            _ = try StudioDesignToolpath(data: data)
            preconditionFailure("Accepted an invalid slice preview")
        } catch StudioDesignToolpath.FormatError.invalidData {}
    }

    private static func fixture(width: Float = 0.4, tool: Float = 2, secondLayerEnd: Int = 1) throws -> Data {
        let header: [String: Any] = [
            "bounds": [0, 0, 6, 0], "machine": "P2S", "seconds": 120,
            "layers": [["z": 0.2, "end": 1, "tools": [1]], ["z": 0.4, "end": secondLayerEnd, "tools": []],
                       ["z": 0.6, "end": 3, "tools": [2, 1]]],
            "channels": [["id": 1, "name": "Mint", "color": "#52AA74", "grams": 1.8],
                         ["id": 2, "name": "Blue", "color": "#396CF0", "grams": 2.1]],
            "breakdown": ["changes": 2, "use": ["purge": ["grams": 0.4], "tower": ["grams": 0.6]],
                          "feature_seconds": ["Outer wall": 80]]
        ]
        var metadata = try JSONSerialization.data(withJSONObject: header)
        while !metadata.count.isMultiple(of: 4) { metadata.append(32) }

        var data = Data()
        append(UInt32(metadata.count), to: &data)
        data.append(metadata)
        let moves: [[Float]] = [[0, 0, 0.2, 1, 0, 0.2, width, 0.2, 1],
                                [1, 0, 0.6, 3, 0, 0.6, 0.4, 0.2, tool],
                                [3, 0, 0.6, 6, 0, 0.6, 0.4, 0.2, 1]]
        for move in moves { for field in move { append(field.bitPattern, to: &data) } }
        return data
    }

    private static func append(_ value: UInt32, to data: inout Data) {
        var littleEndian = value.littleEndian
        withUnsafeBytes(of: &littleEndian) { data.append(contentsOf: $0) }
    }
}
