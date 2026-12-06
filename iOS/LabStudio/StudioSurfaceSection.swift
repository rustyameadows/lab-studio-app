import Foundation

/// The relief above the nominal tile base along the horizontal plane in the preview STL.
nonisolated struct StudioSurfaceSection: Equatable, Sendable {
    struct Point: Equatable, Sendable {
        let x: Double
        let relief: Double
    }

    static let width = 42.0
    static let center = width / 2
    static let maximumRelief = 1.8
    private static let base = 2.4
    private static let tolerance = 0.0001

    let points: [Point]

    @concurrent
    static func measure(_ mesh: Data) async -> Self? {
        Self(binarySTL: mesh)
    }

    init?(binarySTL mesh: Data) {
        guard mesh.count >= 84, (mesh.count - 84).isMultiple(of: 50) else { return nil }
        let intersections: [Point]? = mesh.withUnsafeBytes { bytes in
            let count = Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: 80, as: UInt32.self)))
            guard count == (bytes.count - 84) / 50 else { return nil }
            var points: [Point] = []

            func number(_ offset: Int) -> Double {
                let bits = UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self))
                return Double(Float(bitPattern: bits))
            }
            func vertex(_ offset: Int) -> SIMD3<Double> {
                SIMD3(number(offset), number(offset + 4), number(offset + 8))
            }
            func record(x: Double, z: Double) {
                guard x.isFinite, z.isFinite, (-Self.tolerance...Self.width + Self.tolerance).contains(x),
                      (Self.base - Self.tolerance...Self.base + Self.maximumRelief + Self.tolerance).contains(z) else { return }
                let height = z - Self.base
                points.append(.init(x: min(Self.width, max(0, x)), relief: height < Self.tolerance ? 0 : height))
            }
            func intersect(_ first: SIMD3<Double>, _ second: SIMD3<Double>) {
                let a = first.y - Self.center
                let b = second.y - Self.center
                if abs(a) < Self.tolerance { record(x: first.x, z: first.z) }
                if (a < -Self.tolerance && b > Self.tolerance) || (a > Self.tolerance && b < -Self.tolerance) {
                    let fraction = a / (a - b)
                    let point = first + (second - first) * fraction
                    record(x: point.x, z: point.z)
                }
            }

            for index in 0..<count {
                if index.isMultiple(of: 512), Task.isCancelled { return nil }
                let start = 84 + index * 50
                // The generated slab is a height field. Only upward-facing facets describe its relief.
                guard number(start + 8) > 0 else { continue }
                let a = vertex(start + 12), b = vertex(start + 24), c = vertex(start + 36)
                intersect(a, b)
                intersect(b, c)
                intersect(c, a)
            }
            return points
        }
        guard let intersections else { return nil }
        var section: [Point] = []
        for point in intersections.sorted(by: { $0.x < $1.x }) {
            if let previous = section.last, point.x - previous.x < Self.tolerance {
                section[section.count - 1] = Point(x: previous.x, relief: max(previous.relief, point.relief))
            } else {
                section.append(point)
            }
        }
        guard section.count >= 2, let first = section.first, let last = section.last,
              first.x <= Self.tolerance, last.x >= Self.width - Self.tolerance else { return nil }
        points = section
    }

    func relief(at distance: Double) -> Double {
        guard distance.isFinite else { return 0 }
        if distance <= points[0].x { return points[0].relief }
        if distance >= points[points.count - 1].x { return points[points.count - 1].relief }
        var lower = 0
        var upper = points.count - 1
        while upper - lower > 1 {
            let middle = (lower + upper) / 2
            if points[middle].x <= distance { lower = middle }
            else { upper = middle }
        }
        let a = points[lower], b = points[upper]
        return a.relief + (b.relief - a.relief) * (distance - a.x) / (b.x - a.x)
    }
}
