import Foundation
import JavaScriptCore
import simd

nonisolated struct StudioCatalogReel: Hashable, Sendable {
    struct Profile: Codable, Hashable, Sendable {
        struct Appearance: Codable, Hashable, Sendable {
            let face: String
            let tone: String?
            let band: String?
            let core: String?
            let ink: String?
            let transparent: Bool?
            let fullLabel: Bool?

            enum CodingKeys: String, CodingKey {
                case face, tone, band, core, ink, transparent
                case fullLabel = "full_label"
            }
        }

        let id: String
        let appearance: Appearance
        let format: String
        let diameters: [Double]
        let estimated: [String: Double]
        let published: [String: Double]
        let size: Double?

        enum CodingKeys: String, CodingKey {
            case id, appearance, format
            case diameters = "diameters_mm"
            case estimated = "estimated_mm"
            case published = "published_mm"
            case size = "net_g"
        }
    }

    let profile: Profile
    let json: String
    let diameter: Double
    let grams: Double?
    let pitch: Float

    init?(json data: Data, diameter: Double?, grams: Double?) {
        guard data.count <= 64_000, let profile = try? JSONDecoder().decode(Profile.self, from: data),
              let object = try? JSONSerialization.jsonObject(with: data),
              let sorted = try? JSONSerialization.data(withJSONObject: object, options: .sortedKeys),
              let json = String(data: sorted, encoding: .utf8) else { return nil }
        let dimensions = profile.estimated.merging(profile.published) { _, published in published }
        guard let outer = dimensions["outer"], outer.isFinite, outer > 0,
              let width = dimensions["width"], width.isFinite, width > 0, width <= outer,
              let bore = dimensions["bore"], bore.isFinite, bore >= 0, bore < outer,
              let barrel = dimensions["barrel"], barrel.isFinite, barrel >= 0, barrel < outer else { return nil }
        let measured = diameter.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let strand = measured ?? profile.diameters.first ?? 1.75
        guard strand >= 0.5, strand <= 5, 2 * width / strand <= 1500 else { return nil }
        self.profile = profile
        self.json = json
        self.diameter = strand
        self.grams = grams.flatMap { $0.isFinite ? max(0, $0) : nil }
        pitch = Float(2 * strand / outer)
    }

    static func loose(diameter: Double?, grams: Double?) -> Self {
        let dimensions: [String: Double] = ["outer": 150, "width": 12, "bore": 135, "barrel": 135]
        let appearance = Profile.Appearance(face: "none", tone: nil, band: nil, core: "none", ink: nil,
                                            transparent: nil, fullLabel: nil)
        let profile = Profile(id: "generic-coil", appearance: appearance, format: "coil",
                              diameters: [], estimated: dimensions, published: [:], size: nil)
        let json = """
        {"id":"generic-coil","format":"coil","diameters_mm":[],"published_mm":{},
         "estimated_mm":{"outer":150,"width":12,"bore":135,"barrel":135},"appearance":{"face":"none","core":"none"}}
        """
        let strand = diameter.flatMap { (0.5...5).contains($0) ? $0 : nil } ?? 1.75
        return Self(profile: profile, json: json, diameter: strand,
                    grams: grams.flatMap { $0.isFinite ? max(0, $0) : nil }, pitch: Float(2 * strand / 150))
    }

    func withFillFraction(_ fraction: Double?) -> Self {
        guard grams == nil, let fraction, fraction.isFinite, let capacity = profile.size,
              capacity.isFinite, capacity > 0 else { return self }
        return Self(profile: profile, json: json, diameter: diameter,
                    grams: min(1, max(0, fraction)) * capacity, pitch: pitch)
    }

    private init(profile: Profile, json: String, diameter: Double, grams: Double?, pitch: Float) {
        self.profile = profile
        self.json = json
        self.diameter = diameter
        self.grams = grams
        self.pitch = pitch
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.json == rhs.json && lhs.diameter == rhs.diameter && lhs.grams == rhs.grams
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(json)
        hasher.combine(diameter)
        hasher.combine(grams)
    }
}

// Each instance and its JSContext are owned by a single geometry worker.
nonisolated final class StudioCatalogMeshSource {
    private let context: JSContext
    private let generate: JSValue

    init?() {
        guard let earcut = Self.script("earcut"), let reels = Self.script("reels"),
              let context = JSContext() else { return nil }
        let script = """
        (() => {
        \(earcut)
        \(reels)
        return (profile, diameter, remaining) => reelMesh(JSON.parse(profile), diameter, remaining);
        })()
        """
        guard let generate = context.evaluateScript(script), !generate.isUndefined,
              context.exception == nil else { return nil }
        self.context = context
        self.generate = generate
    }

    func mesh<T>(for reel: StudioCatalogReel, read: (UnsafeBufferPointer<Float>) -> T) -> T? {
        context.exception = nil
        let remaining: Any = reel.grams.map { $0 as Any } ?? NSNull()
        guard let result = generate.call(withArguments: [reel.json, reel.diameter, remaining]),
              context.exception == nil, result.isObject, let contextRef = context.jsGlobalContextRef,
              let object = result.jsValueRef else { return nil }
        var error: JSValueRef?
        let count = JSObjectGetTypedArrayLength(contextRef, object, &error)
        guard error == nil, count <= 6_300_000, count.isMultiple(of: 21) else { return nil }
        if count == 0 { return read(UnsafeBufferPointer(start: nil, count: 0)) }
        guard let memory = JSObjectGetTypedArrayBytesPtr(contextRef, object, &error), error == nil else { return nil }
        let values = memory.bindMemory(to: Float.self, capacity: count)
        return withExtendedLifetime(result) { read(UnsafeBufferPointer(start: values, count: count)) }
    }

    private static func script(_ name: String) -> String? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "js"),
              let body = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return body.split(separator: "\n", omittingEmptySubsequences: false).compactMap { line in
            if line.hasPrefix("import ") { return nil }
            if line.hasPrefix("export default ") { return String(line.dropFirst("export default ".count)) }
            if line.hasPrefix("export ") { return String(line.dropFirst("export ".count)) }
            return String(line)
        }.joined(separator: "\n")
    }
}

nonisolated enum StudioReelCatalog {
    private static let profiles: [String: Data] = {
        guard let url = Bundle.main.url(forResource: "spool-catalog", withExtension: "json"),
              let data = try? Data(contentsOf: url, options: .mappedIfSafe),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = object["profiles"] as? [[String: Any]] else { return [:] }
        return rows.reduce(into: [:]) { profiles, row in
            guard let id = row["id"] as? String else { return }
            profiles[id] = try? JSONSerialization.data(withJSONObject: row, options: .sortedKeys)
        }
    }()

    static func profile(_ id: String?) -> Data? {
        id.flatMap { profiles[$0] }
    }
}
