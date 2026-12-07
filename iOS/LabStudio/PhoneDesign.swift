import SwiftUI

private nonisolated struct PhoneDesignObject: Decodable, Identifiable, Sendable {
    let key: String
    let name: String
    let group: String
    let width: Double
    let height: Double
    var id: String { key }
}

private nonisolated struct PhoneDesignCatalog: Decodable, Sendable {
    let objects: [PhoneDesignObject]
    let designs: [StudioRecord]
}

private nonisolated struct PhoneDesignBand: Identifiable, Sendable {
    let id: Int
    let start: Int
    let count: Int
    let from: Double
    let to: Double
    var indices: Range<Int> { start..<(start + count) }
    var name: String { "Band \(id + 1)" }
}

private nonisolated struct PhoneDesignDraft: Equatable, Sendable {
    static let neutral = "#C4C0B8"
    static let chipCenter = 27.2 / 39.0
    static let chess = ["pawn", "knight", "bishop", "rook", "queen", "king"]
    var fields: StudioFields

    init(_ fields: StudioFields) {
        self.fields = fields
        self.fields.removeValue(forKey: "id")
        self.fields.removeValue(forKey: "revision")
    }

    init(object: PhoneDesignObject, filaments: [StudioRecord]) {
        let blank: StudioFields = ["filament": .int(0), "surface": .string(""), "pattern": .string("")]
        self.init([
            "form": .string(object.key), "name": .string(object.name), "width": .double(object.width),
            "height": .double(object.height), "layer": .double(0.2), "waist": .int(100),
            "rotation": .int(0), "sectors": .int(1), "cuts": .array([]),
            "regions": .array([.object(blank)]), "pattern_specs": .object([:])
        ])
        guard object.key == "poker-chip", object.height >= 3 else { return }
        let pla = filaments.filter { $0.text("material").uppercased().hasPrefix("PLA") }
        var pool = pla.isEmpty ? filaments : pla
        let color = Self.closest("#28449C", takingFrom: &pool) ?? 0
        if pla.isEmpty, let base = filaments.first(where: { $0.recordID == color }) {
            pool = pool.filter { $0.text("material") == base.text("material") }
        }
        let spot = Self.closest("#F5F1DF", takingFrom: &pool)
        let face: StudioValue = .object(["filament": .int(spot ?? color), "layers": .int(3),
                                        "diameter_ratio": .double(Self.chipCenter)])
        fields["face_inlays"] = .object(["front": face, "back": face])
        fields["cuts"] = .array([.double(0.6), .double(2.6)])
        fields["band_sectors"] = .array([.int(1), .int(24), .int(1)])
        fields["rotation"] = .double(-7.5)
        let colors = spot.map { [$0, color, color] } ?? [color]
        fields["regions"] = .array((0..<26).map { index in
            var region = blank
            region["filament"] = .int((1..<25).contains(index) ? colors[(index - 1) % colors.count] : color)
            return .object(region)
        })
        if let spot, color > 0 { setSequences([[], [.int(spot), .int(color), .int(color)], []]) }
    }

    var name: String { fields["name"]?.string ?? "Design" }
    var form: String { fields["form"]?.string ?? "" }
    var height: Double { fields["height"]?.number ?? 0 }
    var width: Double { fields["width"]?.number ?? 0 }
    var layer: Double { fields["layer"]?.number ?? 0.2 }
    var cuts: [Double] { fields["cuts"]?.array?.compactMap(\.number) ?? [] }
    var regions: [StudioValue] { fields["regions"]?.array ?? [] }
    var patterns: StudioFields { fields["pattern_specs"]?.object ?? [:] }

    var bands: [PhoneDesignBand] {
        let boundaries = cuts + [height]
        let counts = fields["band_sectors"]?.array?.compactMap(\.int) ?? []
        let common = fields["sectors"]?.int ?? 1
        var start = 0
        return boundaries.enumerated().map { index, to in
            let count = counts.indices.contains(index) ? counts[index] : common
            let band = PhoneDesignBand(id: index, start: start, count: count,
                                       from: index > 0 ? boundaries[index - 1] : 0, to: to)
            start += count
            return band
        }
    }

    var sequences: [[StudioValue]] {
        let saved = fields["band_repeats"]?.array ?? []
        return bands.map { saved.indices.contains($0.id) ? saved[$0.id].array ?? [] : [] }
    }

    var validStructure: Bool {
        height.isFinite && height > 0 && width.isFinite && width > 0 && (0.08...0.32).contains(layer) &&
        bands.count <= 96 && bands.allSatisfy { (1...48).contains($0.count) } &&
        bands.last.map { $0.start + $0.count == regions.count } == true && regions.count <= 96 &&
        regions.allSatisfy { $0.object != nil }
    }

    func region(at index: Int) -> StudioFields {
        regions.indices.contains(index) ? regions[index].object ?? [:] : [:]
    }

    func face(_ key: String) -> StudioFields? { fields["face_inlays"]?.object?[key]?.object }

    func validateInlays() throws {
        let inlays = ["front", "back"].compactMap(face)
        func thickness(at ratio: Double) -> Double {
            let grooveSlope = min(1, max(0, (ratio * 19.5 - 13.6) / 0.3))
            return height * (1 - 0.25 * grooveSlope)
        }
        let fractions = inlays.map { $0["diameter_ratio"]?.number ?? Self.chipCenter }
        let depths = inlays.map { Double($0["layers"]?.int ?? 3) * layer }
        let valid = zip(fractions, depths).allSatisfy { fraction, depth in depth <= thickness(at: fraction) + 0.000001 }
        let fitsBoth = fractions.count != 2 || depths.reduce(0, +) <= thickness(at: min(fractions[0], fractions[1])) + 0.000001
        guard valid, fitsBoth else {
            throw StudioAPIError.http(400, "Reduce the inlay depth to fit the chip thickness.")
        }
    }

    mutating func setFace(_ key: String, fields entry: StudioFields?) {
        var faces = fields["face_inlays"]?.object ?? [:]
        faces[key] = entry.map(StudioValue.object)
        fields["face_inlays"] = faces.isEmpty ? nil : .object(faces)
    }

    mutating func editRegion(_ index: Int, _ edit: (inout StudioFields) -> Void) {
        var regions = regions
        guard regions.indices.contains(index), var region = regions[index].object else { return }
        edit(&region)
        regions[index] = .object(region)
        fields["regions"] = .array(regions)
    }

    mutating func setFilament(_ id: Int, region: Int) {
        if let band = bands.first(where: { $0.indices.contains(region) }), !sequences[band.id].isEmpty {
            var next = sequences
            next[band.id] = []
            setSequences(next)
        }
        editRegion(region) { $0["filament"] = .int(id) }
    }

    mutating func repeatColors(_ ids: [Int], in band: PhoneDesignBand) {
        var next = sequences
        next[band.id] = ids.map(StudioValue.int)
        setSequences(next)
        guard !ids.isEmpty else { return }
        for (offset, index) in band.indices.enumerated() {
            editRegion(index) { region in
                guard region["surface_inks"]?.bool != true, (region["pattern"]?.string ?? "").isEmpty else { return }
                region["filament"] = .int(ids[offset % ids.count])
            }
        }
    }

    mutating func selectPattern(_ key: String, spec: StudioFields?, region: Int) {
        if let spec, patterns[key] == nil {
            var next = patterns
            next[key] = .object(spec)
            fields["pattern_specs"] = .object(next)
        }
        editRegion(region) { assignment in
            assignment["surface_inks"] = .bool(key == "finish")
            assignment["pattern"] = .string(key == "finish" ? "" : key)
        }
    }

    mutating func setPatternInk(_ id: Int, slot: Int, region: Int, source: StudioFields) {
        guard let key = self.region(at: region)["pattern"]?.string,
              var palette = (patterns[key]?.object ?? source)["palette"]?.array,
              palette.indices.contains(slot), palette[slot] != .int(id) else { return }
        var spec = patterns[key]?.object ?? source
        if let other = palette.firstIndex(of: .int(id)) { palette[other] = palette[slot] }
        palette[slot] = .int(id)
        spec["palette"] = .array(palette)
        let shared = regions.enumerated().contains { $0.offset != region && $0.element.object?["pattern"]?.string == key }
        let local = shared ? "study-local-" + UUID().uuidString.lowercased() : key
        var next = patterns
        next[local] = .object(spec)
        fields["pattern_specs"] = .object(next)
        if shared { editRegion(region) { $0["pattern"] = .string(local) } }
    }

    mutating func setHeight(_ height: Double) throws {
        let next = cuts.map { Self.snapped($0 * height / self.height, to: layer) }
        guard Self.fits(next, height: height, layer: layer) else {
            throw StudioAPIError.http(400, "The bands need at least one print layer each.")
        }
        fields["height"] = .double(height)
        setCuts(next)
    }

    mutating func setCut(_ index: Int, _ value: Double) throws {
        var next = cuts
        guard next.indices.contains(index) else { return }
        next[index] = Self.snapped(value, to: layer)
        guard Self.fits(next, height: height, layer: layer) else {
            throw StudioAPIError.http(400, "Place band boundaries at least one print layer apart.")
        }
        setCuts(next)
    }

    mutating func split(_ band: PhoneDesignBand) throws {
        let cut = Self.snapped((band.from + band.to) / 2, to: layer)
        let bands = bands
        var next = cuts
        next.insert(cut, at: band.id)
        guard bands.count < 48, regions.count + band.count <= 96,
              Self.fits(next, height: height, layer: layer) else {
            throw StudioAPIError.http(400, "Add a band only where two print layers fit. The design can use up to 48 bands and 96 regions.")
        }
        var sources = bands
        sources.insert(band, at: band.id)
        reshape(next, sources: sources, counts: sources.map(\.count))
    }

    mutating func merge(_ band: PhoneDesignBand) {
        var next = cuts
        guard !next.isEmpty else { return }
        next.remove(at: band.id == 0 ? 0 : band.id - 1)
        var sources = bands
        sources.remove(at: band.id)
        reshape(next, sources: sources, counts: sources.map(\.count))
    }

    mutating func setSectors(_ count: Int, band: Int?) throws {
        let sources = bands
        let counts = sources.map { band == nil || $0.id == band ? count : $0.count }
        guard (1...48).contains(count), counts.reduce(0, +) <= 96 else {
            throw StudioAPIError.http(400, "The design can use up to 96 regions across all height bands.")
        }
        reshape(cuts, sources: sources, counts: counts)
    }

    private mutating func reshape(_ cuts: [Double], sources: [PhoneDesignBand], counts: [Int]) {
        let original = regions
        let originalSequences = sequences
        let assignments = zip(sources, counts).flatMap { source, count in
            (0..<count).map { original[source.start + ($0 * source.count / count)] }
        }
        setCuts(cuts)
        fields["regions"] = .array(assignments)
        fields["sectors"] = .int(counts[0])
        fields["band_sectors"] = counts.allSatisfy { $0 == counts[0] } ? nil : .array(counts.map(StudioValue.int))
        let remapped = sources.map { originalSequences[$0.id] }
        setSequences(remapped)
        for band in bands { repeatColors(remapped[band.id].compactMap(\.int), in: band) }
    }

    private mutating func setCuts(_ next: [Double]) { fields["cuts"] = .array(next.map(StudioValue.double)) }

    private mutating func setSequences(_ next: [[StudioValue]]) {
        fields["band_repeats"] = next.allSatisfy(\.isEmpty) ? nil : .array(next.map(StudioValue.array))
    }

    private static func snapped(_ value: Double, to layer: Double) -> Double {
        ((value / layer).rounded() * layer * 100_000).rounded() / 100_000
    }

    private static func fits(_ cuts: [Double], height: Double, layer: Double) -> Bool {
        zip([0] + cuts, cuts + [height]).allSatisfy { previous, next in next - previous >= layer - 0.000001 }
    }

    static func closest(_ target: String, takingFrom pool: inout [StudioRecord]) -> Int? {
        func rgb(_ hex: String) -> SIMD3<Double> {
            let value = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0xC4C0B8
            return SIMD3(Double(value >> 16 & 255), Double(value >> 8 & 255), Double(value & 255))
        }
        let wanted = rgb(target)
        func distance(_ record: StudioRecord) -> Double {
            let difference = rgb(record.text("color")) - wanted
            return difference.x * difference.x + difference.y * difference.y + difference.z * difference.z
        }
        guard let index = pool.indices.min(by: { distance(pool[$0]) < distance(pool[$1]) }) else { return nil }
        return pool.remove(at: index).recordID
    }

    static func layeredCheck(_ profile: StudioRecord, filaments: [StudioRecord]) -> StudioFields? {
        guard let bands = profile.fields["band_layers"]?.int, (4...80).contains(bands),
              let edges = profile.fields["edge_layers"]?.int, (1...((bands - 2) / 2)).contains(edges),
              let pitch = profile.fields["pitch"]?.number, pitch.isFinite, pitch > 0,
              let layer = profile.fields["layer"]?.number, [0.12, 0.16, 0.2, 0.24, 0.28].contains(layer) else { return nil }
        let roles = ["ground", "warp", "weft"]
        let examples = ["#FBF9F2", "#EB923D", "#6EAFE1"]
        let bindings = profile.fields["bindings"]?.object ?? [:]
        let available = Set(filaments.compactMap(\.recordID))
        func assigned(_ role: String) -> Int? {
            guard let value = bindings[role]?.int, available.contains(value) else { return nil }
            return value
        }
        func family(_ material: String) -> Substring? {
            material.uppercased().split(whereSeparator: { " +_-".contains($0) }).first
        }
        var allFilaments = filaments
        guard let ground = assigned("ground") ?? closest(examples[0], takingFrom: &allFilaments),
              let base = filaments.first(where: { $0.recordID == ground }) else { return nil }
        let baseFamily = family(base.text("material"))
        let compatible = filaments.filter { family($0.text("material")) == baseFamily }
        let ids = [ground] + roles.indices.dropFirst().compactMap { index in
            var pool = compatible
            return assigned(roles[index]) ?? closest(examples[index], takingFrom: &pool)
        }
        guard ids.count == roles.count else { return nil }
        var seen = Set<Int>()
        let palette = ids.filter { seen.insert($0).inserted }
        let indices = ids.compactMap { palette.firstIndex(of: $0) }
        let paints = profile.fields["line_paint"]?.object ?? [:]
        let rows: [StudioValue] = (0..<(bands * 2)).map { index in
            let course = index % bands
            let zone: String
            let line: Int
            switch (index, course) {
            case (0..<bands, _): (zone, line) = ("plain", course + 1)
            case (_, 0..<edges): (zone, line) = ("lower", course + 1)
            case (_, (bands - edges)..<bands): (zone, line) = ("upper", course - (bands - edges) + 1)
            default: (zone, line) = ("crossing", course - edges + 1)
            }
            let preset = zone == "plain" ? [0, 1] : (zone == "crossing" && line.isMultiple(of: 2) == false ? [2, 1] : [2, 2])
            let pair = paints["\(zone):\(line)"]?.array?.compactMap { value in value.string.flatMap { roles.firstIndex(of: $0) } }
            let roles = pair.flatMap { $0.count == 2 ? $0 : nil } ?? preset
            return .array(roles.map { .int(indices[$0]) })
        }
        let repeatCount = Int(min(12, max(1, (Double.pi * 20 / (2 * pitch)).rounded())))
        return ["name": .string(profile.title), "shape": .string("cylinder"), "layer": .double(layer),
                "repeats": .int(repeatCount), "rows": .array(rows), "palette": .array(palette.map(StudioValue.int))]
    }
}

private nonisolated struct PhoneDesignHistory: Sendable {
    var draft: PhoneDesignDraft
    private(set) var undo: [PhoneDesignDraft] = []
    private(set) var redo: [PhoneDesignDraft] = []

    mutating func commit(_ next: PhoneDesignDraft) {
        guard next != draft else { return }
        undo.append(draft)
        if undo.count > 60 { undo.removeFirst(undo.count - 60) }
        redo.removeAll()
        draft = next
    }

    mutating func stepBack() {
        guard let previous = undo.popLast() else { return }
        redo.append(draft)
        draft = previous
    }

    mutating func stepForward() {
        guard let next = redo.popLast() else { return }
        undo.append(draft)
        draft = next
    }
}

nonisolated struct PhoneDesignPatternSelection {
    let key: String
    let fields: StudioFields
    let connection: UUID

    static func layeredCheck(_ profile: StudioRecord, filaments: [StudioRecord]) -> StudioFields? {
        PhoneDesignDraft.layeredCheck(profile, filaments: filaments)
    }
}

struct PhoneDesign: View {
    @Environment(PhoneStudio.self) private var studio
    var objectsOnly = false
    var pattern: PhoneDesignPatternSelection? = nil
    @State private var catalog: PhoneDesignCatalog?
    @State private var catalogConnection: UUID?
    @State private var issue: String?
    @State private var retry = 0

    private struct Request: Equatable {
        let connection: UUID
        let online: Bool
        let retry: Int
    }

    private var request: Request {
        Request(connection: studio.connectionID, online: studio.online && !studio.opening, retry: retry)
    }

    var body: some View {
        Group {
            if let pattern, pattern.connection != request.connection {
                ContentUnavailableView("Studio changed", systemImage: "externaldrive.badge.exclamationmark",
                                       description: Text("Choose a pattern from the current Studio."))
            } else if catalogConnection == request.connection, let catalog {
                library(catalog)
            } else if !request.online {
                ContentUnavailableView("Design is offline", systemImage: "wifi.slash",
                                       description: Text("Connect to your Studio to open its object library."))
            } else if let issue {
                ContentUnavailableView {
                    Label("Design unavailable", systemImage: "cube")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try Again") { retry += 1 }
                }
            } else {
                ProgressView("Opening object library")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle(objectsOnly || pattern != nil ? "Object Library" : "Design")
        .background(PhoneColor.paper.ignoresSafeArea())
        .task(id: request) { [request] in await load(request) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                PhoneDesignImportButton(connection: request.connection) { retry += 1 }
                    .disabled(!request.online)
            }
        }
    }

    private func library(_ catalog: PhoneDesignCatalog) -> some View {
        List {
            if !request.online { PhoneTag(title: "Offline", icon: "wifi.slash") }
            if let issue { PhoneProblem(message: issue) }
            if let pattern {
                Section {
                    Text(pattern.fields["name"]?.string ?? "Pattern")
                        .font(.headline)
                } footer: {
                    Text("Choose an object to apply this pattern and continue editing in Design.")
                }
            }
            if !objectsOnly, pattern == nil, !catalog.designs.isEmpty {
                Section("Saved designs") {
                    ForEach(catalog.designs) { design in
                        if let id = design.recordID {
                            NavigationLink {
                                PhoneDesignEditor(start: .saved(id), source: request.connection) { retry += 1 }
                            } label: {
                                Label(design.title, systemImage: "cube.transparent")
                            }
                            .disabled(!request.online)
                        }
                    }
                }
            }
            if objectsOnly || pattern != nil {
                ForEach(Array(Set(catalog.objects.map(\.group))).sorted(), id: \.self) { group in
                    Section(group) {
                        ForEach(catalog.objects.filter { $0.group == group }) { object in
                            NavigationLink {
                                PhoneDesignEditor(start: .object(object, pattern: pattern), source: request.connection) { retry += 1 }
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(object.name)
                                    Text("\(object.width.formatted(.number.precision(.fractionLength(0...1)))) × \(object.height.formatted(.number.precision(.fractionLength(0...1)))) mm")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            .disabled(!request.online)
                        }
                    }
                }
            } else {
                NavigationLink { PhoneDesign(objectsOnly: true) } label: {
                    Label("Object Library", systemImage: "cube.transparent")
                }
            }
        }
        .scrollContentBackground(.hidden)
        .refreshable { await load(request) }
    }

    private func load(_ request: Request) async {
        guard request.online, let api = studio.api else { return }
        issue = nil
        do {
            let result: PhoneDesignCatalog = try await api.read("design")
            guard self.request == request, !Task.isCancelled else { return }
            catalog = result
            catalogConnection = request.connection
        } catch {
            guard self.request == request, !Task.isCancelled else { return }
            issue = (error as? StudioAPIError)?.status == 404
                ? "Update your Studio host to use Design on iPhone."
                : error.localizedDescription
        }
    }
}

private nonisolated enum PhoneDesignStart {
    case object(PhoneDesignObject, pattern: PhoneDesignPatternSelection?)
    case saved(Int)
}

private struct PhoneDesignEditor: View {
    @Environment(PhoneStudio.self) private var studio
    @AppStorage("phoneDesignFreeOrbit") private var freeOrbit = false
    @AppStorage("phoneDesignCanvasPattern") private var canvasPattern = PhoneDesignCanvasPattern.dots
    @AppStorage("phoneDesignCanvasBackground") private var canvasBackground = ""
    @AppStorage("phoneDesignCanvasRegionOutlines") private var regionOutlines = false
    let start: PhoneDesignStart
    let source: UUID
    let saved: () -> Void

    @State private var history: PhoneDesignHistory?
    @State private var baseline: PhoneDesignDraft?
    @State private var savedID: Int?
    @State private var savedRevision: Int?
    @State private var surfaces: [StudioRecord] = []
    @State private var layeredChecks: [StudioRecord] = []
    @State private var savedPatterns: [StudioRecord] = []
    @State private var studies: [StudioFields] = []
    @State private var section = EditorSection.form
    @State private var selectedBand = 0
    @State private var selectedSector = 0
    @State private var preview: Data?
    @State private var loadingPreview = false
    @State private var issue: String?
    @State private var remainingIssue: String?
    @State private var previewIssue: String?
    @State private var retry = 0
    @State private var previewRetry = 0
    @State private var performingAction = false
    @State private var shareFile: URL?
    @State private var renamingCopy = false
    @State private var copyName = ""
    @State private var showingExport = false
    @State private var showingRepeat = false
    @State private var showingCanvas = false
    @State private var showRegions = RegionPresentation.all
    @State private var camera = StudioDesignCamera.orbit
    @State private var showingReload = false
    @State private var draftIssue: String?

    private enum EditorSection: String, CaseIterable, Identifiable {
        case form = "Form"
        case regions = "Regions"
        case finish = "Finish"
        var id: Self { self }
    }

    private enum RegionPresentation: String, CaseIterable, Identifiable {
        case all = "Show All"
        case highlight = "Highlight Region"
        case isolate = "Isolate Region"
        var id: Self { self }
    }

    private struct LoadRequest: Equatable {
        let online: Bool
        let retry: Int
    }

    private struct PreviewRequest: Equatable {
        let version: StudioFields?
        let online: Bool
        let retry: Int
    }

    private var connected: Bool { studio.connectionID == source && studio.online && !studio.opening }
    private var filaments: [StudioRecord] {
        studio.records("filaments").filter { ($0.recordID ?? 0) > 0 && !$0.flag("pending") }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    private var colors: [Int: String] {
        Dictionary(filaments.compactMap { record in record.recordID.map { ($0, record.text("color")) } },
                   uniquingKeysWith: { first, _ in first })
    }

    private var loadRequest: LoadRequest { LoadRequest(online: connected, retry: retry) }

    private var previewRequest: PreviewRequest {
        var version = history?.draft.fields
        if version != nil { version?["name"] = .string("Design preview") }
        return PreviewRequest(version: version, online: connected, retry: previewRetry)
    }

    var body: some View {
        Group {
            if studio.connectionID != source {
                ContentUnavailableView("Studio changed", systemImage: "externaldrive.badge.exclamationmark",
                                       description: Text("Reopen Design from the current Studio."))
            } else if let draft = history?.draft {
                editor(draft)
            } else if let issue {
                ContentUnavailableView {
                    Label("Couldn’t open the design", systemImage: "cube")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try Again") { retry += 1 }.disabled(!connected)
                }
            } else if connected {
                ProgressView("Opening the design").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView("Design is offline", systemImage: "wifi.slash")
            }
        }
        .navigationTitle(history?.draft.name ?? "Design")
        .navigationBarTitleDisplayMode(.inline)
        .background(PhoneColor.paper.ignoresSafeArea())
        .toolbar { toolbar }
        .task(id: loadRequest) { [loadRequest] in await load(loadRequest) }
        .task(id: previewRequest) { [previewRequest] in await render(previewRequest) }
        .onChange(of: history?.draft) { persistDraft() }
        .modifier(PhoneShare(url: $shareFile))
        .alert("Save a copy", isPresented: $renamingCopy) {
            TextField("Design name", text: $copyName)
            Button("Cancel", role: .cancel) {}
            Button("Save") { save(copy: copyName) }.disabled(copyName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .confirmationDialog("Reload the saved design?", isPresented: $showingReload) {
            Button("Reload", role: .destructive) {
                if let recoveryURL { try? FileManager.default.removeItem(at: recoveryURL) }
                history = nil
                preview = nil
                retry += 1
            }
        } message: {
            Text("Unsaved changes in this editor will be discarded.")
        }
        .sheet(isPresented: $showingExport) {
            if let draft = history?.draft { PhoneDesignExport(recipe: draft.fields, source: source) }
        }
        .sheet(isPresented: $showingCanvas) {
            PhoneDesignCanvasSettings(pattern: $canvasPattern, background: $canvasBackground, regionOutlines: $regionOutlines)
        }
    }

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        if let history, studio.connectionID == source {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("Undo", systemImage: "arrow.uturn.backward") {
                        self.history?.stepBack()
                        repairSelection()
                    }.disabled(history.undo.isEmpty || performingAction)
                    Button("Redo", systemImage: "arrow.uturn.forward") {
                        self.history?.stepForward()
                        repairSelection()
                    }.disabled(history.redo.isEmpty || performingAction)
                    Divider()
                    Button("Save", systemImage: "tray.and.arrow.down") { save() }
                        .disabled(!connected || performingAction || history.draft == baseline)
                    Button("Save a Copy…", systemImage: "plus.square.on.square") {
                        copyName = history.draft.name + " copy"
                        renamingCopy = true
                    }.disabled(!connected || performingAction)
                    if savedID != nil {
                        Button("Reload Saved Version…", systemImage: "arrow.clockwise") { showingReload = true }
                            .disabled(!connected || performingAction)
                    }
                    Button("Export 3MF…", systemImage: "square.and.arrow.up") { showingExport = true }
                        .disabled(!connected || performingAction)
                } label: {
                    Label("Design Actions", systemImage: "ellipsis.circle")
                }
            }
        }
    }

    private func editor(_ draft: PhoneDesignDraft) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 17) {
                if !connected { PhoneTag(title: "Offline", icon: "wifi.slash") }
                previewCard(draft)
                HStack {
                    NavigationLink {
                        PhoneDesignSlice(studio: studio, recipe: draft.fields)
                    } label: {
                        Label("Slice preview", systemImage: "square.stack.3d.up")
                    }
                    .buttonStyle(.bordered)
                    .disabled(!connected || !canSubmit(draft))
                    Spacer()
                    Text(baseline == draft ? "Saved" : "Unsaved changes")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if let issue { PhoneProblem(message: issue) }
                if let remainingIssue { PhoneProblem(message: remainingIssue) }
                if let draftIssue { PhoneProblem(message: draftIssue) }
                if performingAction { ProgressView("Saving design") }
                Picker("Design controls", selection: $section) {
                    ForEach(EditorSection.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                controls(draft)
                    .disabled(performingAction)
            }
            .padding(18)
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: $showingRepeat) {
            let band = activeBand(draft)
            PhoneDesignRepeat(filaments: filaments, sequence: draft.sequences[band.id].compactMap(\.int)) { ids, all in
                edit { next in
                    for band in all ? next.bands : [band] { next.repeatColors(ids, in: band) }
                }
            }
        }
    }

    private func previewCard(_ draft: PhoneDesignDraft) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack {
                if preview != nil {
                    PhoneDesignBackdrop(pattern: canvasPattern, color: canvasBackground)
                } else {
                    RoundedRectangle(cornerRadius: 20).fill(PhoneColor.panel)
                }
                if let preview {
                    StudioDesignPreview(data: preview, filamentColors: colors,
                                        visibility: visibility(draft), camera: camera,
                                        freeOrbit: freeOrbit, showRegionOutlines: regionOutlines)
                    if loadingPreview {
                        ProgressView().controlSize(.small).padding(12)
                            .background(.regularMaterial, in: Circle())
                            .frame(maxHeight: .infinity, alignment: .bottomLeading)
                            .padding(12)
                            .accessibilityLabel("Updating model")
                    }
                } else if loadingPreview {
                    ProgressView("Rendering the design")
                } else if previewIssue == nil {
                    ContentUnavailableView("Connect to render the design", systemImage: "cube")
                } else {
                    Image(systemName: "cube").font(.largeTitle).foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                }
            }
            .frame(height: 295)
            .clipShape(RoundedRectangle(cornerRadius: 20))
            if preview != nil {
                HStack {
                    Menu {
                        Picker("Orientation", selection: $camera) {
                            ForEach(StudioDesignCamera.allCases) { Text($0.title).tag($0) }
                        }
                        Toggle("Free orbit", isOn: $freeOrbit)
                    } label: {
                        Label("View", systemImage: "viewfinder")
                    }
                    Button("Canvas", systemImage: "slider.horizontal.3") { showingCanvas = true }
                    Spacer()
                    if showRegions != .all && section != .form {
                        Button("Show All") { showRegions = .all }
                    }
                }
                .buttonStyle(.bordered)
            }
            if let previewIssue {
                PhoneProblem(message: previewIssue)
                Button("Retry Preview") { previewRetry += 1 }.disabled(!connected)
            }
        }
    }

    @ViewBuilder private func controls(_ draft: PhoneDesignDraft) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            switch section {
            case .form: formControls(draft)
            case .regions: regionControls(draft)
            case .finish: finishControls(draft)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
    }

    private func activeBand(_ draft: PhoneDesignDraft) -> PhoneDesignBand {
        draft.bands[min(selectedBand, draft.bands.count - 1)]
    }

    private func activeRegion(_ draft: PhoneDesignDraft) -> Int {
        let band = activeBand(draft)
        return band.start + min(selectedSector, band.count - 1)
    }

    private func visibility(_ draft: PhoneDesignDraft) -> StudioDesignVisibility {
        guard section != .form, draft.regions.count > 1 else { return .all }
        switch showRegions {
        case .all: return .all
        case .highlight: return .highlight(activeRegion(draft))
        case .isolate: return .isolate(activeRegion(draft))
        }
    }

    private func repairSelection() {
        if let draft = history?.draft {
            selectedBand = min(selectedBand, draft.bands.count - 1)
            selectedSector = min(selectedSector, activeBand(draft).count - 1)
        }
        issue = nil
    }

    private func edit(_ changes: (inout PhoneDesignDraft) throws -> Void) {
        guard var draft = history?.draft else { return }
        do {
            try changes(&draft)
            try draft.validateInlays()
            history?.commit(draft)
            repairSelection()
        } catch { issue = error.localizedDescription }
    }

    private func set(_ field: String, _ value: StudioValue) { edit { $0.fields[field] = value } }

    private func formControls(_ draft: PhoneDesignDraft) -> some View {
        Group {
            TextField("Design name", text: Binding(get: { history?.draft.name ?? "" }, set: { set("name", .string($0)) }))
                .textFieldStyle(.roundedBorder)
            PhoneDesignNumber("Width", value: draft.width, range: 5...150, unit: "mm") { set("width", .double($0)) }
            PhoneDesignNumber("Height", value: draft.height, range: heightRange(draft), unit: "mm") { value in
                edit { try $0.setHeight(value) }
            }
            if PhoneDesignDraft.chess.contains(draft.form) {
                PhoneDesignNumber("Waist", value: draft.fields["waist"]?.number ?? 100, range: 65...140, unit: "%") {
                    set("waist", .double($0))
                }
            }
            PhoneDesignNumber("Layer height", value: draft.layer, range: 0.08...0.32, unit: "mm") { value in
                edit { next in
                    next.fields["layer"] = .double(value)
                    try next.setHeight(next.height)
                }
            }
            if draft.form == "poker-chip" { chipControls(draft) }
        }
    }

    private func heightRange(_ draft: PhoneDesignDraft) -> ClosedRange<Double> {
        if let object = newObject { return min(5, object.height)...150 }
        return min(5, draft.form == "poker-chip" ? 3.2 : draft.height)...150
    }

    private var newObject: PhoneDesignObject? {
        if case .object(let object, _) = start { object } else { nil }
    }

    private func regionControls(_ draft: PhoneDesignDraft) -> some View {
        let band = activeBand(draft)
        return Group {
            regionPicker(draft)
            Stepper("Sectors in \(band.name.lowercased()): \(band.count)", value: Binding(get: { band.count }, set: { value in
                edit { try $0.setSectors(value, band: band.id) }
            }), in: 1...48)
            if draft.bands.count > 1 {
                Stepper("Sectors in all bands: \(draft.bands[0].count)", value: Binding(get: { draft.bands[0].count }, set: { value in
                    edit { try $0.setSectors(value, band: nil) }
                }), in: 1...48)
            }
            PhoneDesignNumber("Rotation", value: draft.fields["rotation"]?.number ?? 0, range: -180...180, unit: "°") {
                set("rotation", .double($0))
            }
            if band.id > 0 {
                PhoneDesignNumber("Band start", value: band.from, range: draft.layer...draft.height, unit: "mm") { value in
                    edit { try $0.setCut(band.id - 1, value) }
                }
            }
            if band.id < draft.cuts.count {
                PhoneDesignNumber("Band end", value: band.to, range: draft.layer...draft.height, unit: "mm") { value in
                    edit { try $0.setCut(band.id, value) }
                }
            }
            Button("Split Band", systemImage: "rectangle.split.1x2") { edit { try $0.split(band) } }
            if draft.bands.count > 1 {
                Button("Merge Band", systemImage: "rectangle.portrait") { edit { $0.merge(band) } }
            }
            Button("Repeat Colors…", systemImage: "repeat") { showingRepeat = true }.disabled(filaments.isEmpty)
        }
    }

    private func regionPicker(_ draft: PhoneDesignDraft) -> some View {
        let band = activeBand(draft)
        return Group {
            Picker("Height band", selection: Binding(get: { selectedBand }, set: { selectedBand = $0; selectedSector = 0 })) {
                ForEach(draft.bands) { Text($0.name).tag($0.id) }
            }
            if band.count > 1 {
                ScrollView(.horizontal) {
                    HStack(spacing: 7) {
                        ForEach(0..<band.count, id: \.self) { offset in
                            sectorButton(offset, draft: draft, band: band)
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
            if draft.regions.count > 1 {
                Picker("Region view", selection: $showRegions) {
                    ForEach(RegionPresentation.allCases) { Text($0.rawValue).tag($0) }
                }
            }
        }
    }

    private func sectorButton(_ offset: Int, draft: PhoneDesignDraft, band: PhoneDesignBand) -> some View {
        let tint = color(for: draft.region(at: band.start + offset), draft: draft)
        return Button { selectedSector = offset } label: {
            HStack(spacing: 5) {
                Circle().fill(PhoneColor.filament(tint)).frame(width: 10, height: 10)
                Text("\(offset + 1)").monospacedDigit()
            }
            .padding(.horizontal, 8)
            .frame(minWidth: 44, minHeight: 44)
            .background(selectedSector == offset ? PhoneColor.selection : PhoneColor.paper, in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Sector \(offset + 1)")
        .accessibilityAddTraits(selectedSector == offset ? .isSelected : [])
    }

    private func color(for region: StudioFields, draft: PhoneDesignDraft) -> String {
        let pattern = region["pattern"]?.string ?? ""
        let first = draft.patterns[pattern]?.object?["palette"]?.array?.first?.int
        let filament = first ?? region["filament"]?.int ?? 0
        return colors[filament] ?? PhoneDesignDraft.neutral
    }

    private func finishControls(_ draft: PhoneDesignDraft) -> some View {
        let index = activeRegion(draft)
        let region = draft.region(at: index)
        let surface = region["surface"]?.string ?? ""
        let surfaceRecord = surfaces.first { reference($0) == surface }
        let pattern = region["pattern"]?.string ?? ""
        let patternSelection = region["surface_inks"]?.bool == true ? "finish" : pattern
        let patternSpec = draft.patterns[pattern]?.object ?? savedPatterns.first { reference($0) == pattern }?.fields
        return Group {
            regionPicker(draft)
            let base = region["filament"]?.int ?? 0
            filamentPicker("Filament", value: base) { id in edit { $0.setFilament(id, region: index) } }
                .disabled(!pattern.isEmpty || region["surface_inks"]?.bool == true)
            Picker("Surface", selection: Binding(get: { surface }, set: { selectSurface($0, region: index) })) {
                Text("Smooth").tag("")
                ForEach(surfaces) { value in Text(value.title).tag(reference(value)) }
                if !surface.isEmpty && surfaceRecord == nil { Text("Saved finish · \(surface)").tag(surface) }
            }
            patternPicker(selection: patternSelection, spec: patternSpec, canUseSurface: !surface.isEmpty, region: index)
            if let patternSpec {
                let palette = patternSpec["palette"]?.array?.compactMap(\.int) ?? []
                ForEach(palette.indices, id: \.self) { slot in
                    filamentPicker("Ink \(slot + 1)", value: palette[slot], allowUnassigned: false) { id in
                        edit { $0.setPatternInk(id, slot: slot, region: index, source: patternSpec) }
                    }
                }
            }
            if let surfaceRecord, surfaceRecord.text("kind") != "smooth" {
                DisclosureGroup("Adjust Surface") { surfaceControls(surfaceRecord, region: region, index: index) }
            }
            if activeBand(draft).count > 1 {
                Button("Apply Finish to Whole Band") {
                    edit { next in
                        for regionIndex in activeBand(draft).indices where regionIndex != index {
                            next.editRegion(regionIndex) { assignment in
                                for field in ["surface", "surface_settings", "pattern", "surface_inks"] {
                                    assignment[field] = region[field]
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func patternPicker(selection: String, spec: StudioFields?, canUseSurface: Bool, region: Int) -> some View {
        let availableStudies = studies.filter { value in
            let count = value["inks"]?.array?.count ?? 0
            return (1...8).contains(count) && count <= filaments.count
        }
        let libraryIncludes = savedPatterns.contains { reference($0) == selection }
        let collectionIncludes = availableStudies.contains { "study-" + ($0["slug"]?.string ?? "") == selection }
        let selectableChecks = filaments.isEmpty ? [] : layeredChecks
        let checksInclude = selectableChecks.contains { checkKey($0) == selection }
        return Picker("Print pattern", selection: Binding(get: { selection }, set: { selectPattern($0, region: region) })) {
            Text("Solid filament").tag("")
            if canUseSurface { Text("Surface filaments").tag("finish") }
            if !selection.isEmpty && selection != "finish" && !libraryIncludes && !collectionIncludes && !checksInclude {
                Text(spec?["name"]?.string ?? "Saved pattern · \(selection)").tag(selection)
            }
            Section("Saved patterns") {
                ForEach(savedPatterns) { value in Text(value.title).tag(reference(value)) }
            }
            if !selectableChecks.isEmpty {
                Section("Layered Check") {
                    ForEach(selectableChecks) { value in Text(value.title).tag(checkKey(value)) }
                }
            }
            Section("Pattern collection") {
                ForEach(availableStudies.indices, id: \.self) { index in
                    let value = StudioRecord(availableStudies[index])
                    Text(value.title).tag("study-" + value.text("slug"))
                }
            }
        }
    }

    private func reference(_ record: StudioRecord) -> String {
        guard let id = record.recordID, let version = record.version else { return "" }
        return "\(id)@\(version)"
    }

    private func checkKey(_ record: StudioRecord) -> String {
        "study-check-\(record.recordID ?? 0)-\(record.version ?? 0)"
    }

    private func choosePatternSpec(_ key: String) -> StudioFields? {
        if let saved = savedPatterns.first(where: { reference($0) == key }) { return saved.fields }
        if let check = layeredChecks.first(where: { checkKey($0) == key }) {
            return PhoneDesignDraft.layeredCheck(check, filaments: filaments)
        }
        guard var study = studies.first(where: { "study-" + ($0["slug"]?.string ?? "") == key }),
              let inks = study["inks"]?.array else { return nil }
        var pool = filaments
        let palette = inks.compactMap { ink in
            PhoneDesignDraft.closest(ink.object?["color"]?.string ?? PhoneDesignDraft.neutral, takingFrom: &pool)
        }
        guard palette.count == inks.count else { return nil }
        study["palette"] = .array(palette.map(StudioValue.int))
        return study
    }

    private func selectPattern(_ key: String, region: Int) {
        let spec = choosePatternSpec(key)
        if key.hasPrefix("study-check-"), spec == nil, history?.draft.patterns[key] == nil {
            issue = "This Layered Check could not bind its ink colors to your filaments."
            return
        }
        edit { $0.selectPattern(key, spec: spec, region: region) }
    }

    private func selectSurface(_ key: String, region: Int) {
        let surface = surfaces.first { reference($0) == key }
        edit { next in
            next.editRegion(region) { assignment in
                assignment["surface"] = .string(key)
                assignment["surface_settings"] = nil
                let bindings = surface?.fields["bindings"]?.object ?? [:]
                let inks = !bindings.isEmpty && (assignment["pattern"]?.string ?? "").isEmpty
                assignment["surface_inks"] = .bool(inks)
                if inks, let ground = bindings["ground"]?.int, colors[ground] != nil { assignment["filament"] = .int(ground) }
            }
        }
    }

    private func filamentPicker(_ label: String, value: Int, allowUnassigned: Bool = true,
                                zeroLabel: String = "Unassigned PLA", select: @escaping @MainActor @Sendable (Int) -> Void) -> some View {
        Picker(label, selection: Binding(get: { value }, set: select)) {
            if allowUnassigned { Text(zeroLabel).tag(0) }
            if value > 0 && colors[value] == nil { Text("Missing filament \(value)").tag(value) }
            ForEach(filaments) { filament in
                if let id = filament.recordID {
                    Label(filament.title, systemImage: "circle.fill")
                        .foregroundStyle(PhoneColor.filament(filament.text("color")))
                        .tag(id)
                }
            }
        }
    }

    private func surfaceControls(_ profile: StudioRecord, region: StudioFields, index: Int) -> some View {
        let settings = region["surface_settings"]?.object ?? [:]
        let resolved = profile.fields.merging(settings, uniquingKeysWith: { _, local in local })
        let kind = profile.text("kind")
        let roles = kind == "weave" ? ["ground", "warp", "weft"] : ["ground", "relief", "crest"]
        let bindings = (profile.fields["bindings"]?.object ?? [:]).merging(settings["bindings"]?.object ?? [:],
                                                                          uniquingKeysWith: { _, local in local })
        return VStack(alignment: .leading, spacing: 10) {
            PhoneDesignNumber("Spacing", value: resolved["pitch"]?.number ?? 2.4, range: 1.2...10, unit: "mm") {
                changeSurface("pitch", to: .double($0), index: index)
            }
            PhoneDesignNumber("Relief", value: resolved["height"]?.number ?? 0.4, range: 0.12...1.8, unit: "mm") {
                changeSurface("height", to: .double($0), index: index)
            }
            PhoneDesignNumber("Angle", value: resolved["angle"]?.number ?? 0, range: -180...180, unit: "°") {
                changeSurface("angle", to: .double($0), index: index)
            }
            if kind == "weave" {
                PhoneDesignNumber("Ribbon width", value: resolved["band_width"]?.number ?? 60, range: 40...92, unit: "%") {
                    changeSurface("band_width", to: .double($0), index: index)
                }
            } else {
                let stops = resolved["color_stops"]?.array?.compactMap(\.int) ?? [18, 62]
                if stops.count == 2 {
                    Stepper("Relief color at \(stops[0])%", value: Binding(get: { stops[0] }, set: {
                        changeSurface("color_stops", to: .array([.int($0), .int(stops[1])]), index: index)
                    }), in: 1...max(1, stops[1] - 1))
                    Stepper("Crest color at \(stops[1])%", value: Binding(get: { stops[1] }, set: {
                        changeSurface("color_stops", to: .array([.int(stops[0]), .int($0)]), index: index)
                    }), in: min(99, stops[0] + 1)...99)
                }
            }
            if kind == "stipple" {
                PhoneDesignNumber("Seed", value: resolved["seed"]?.number ?? 17, range: 0...65535, unit: "") {
                    changeSurface("seed", to: .int(Int($0.rounded())), index: index)
                }
            }
            ForEach(roles, id: \.self) { role in
                filamentPicker(role.capitalized, value: bindings[role]?.int ?? 0, zeroLabel: "Inherit color") { id in
                    var next = settings["bindings"]?.object ?? [:]
                    next[role] = .int(id)
                    changeSurface("bindings", to: .object(next), index: index)
                }
            }
            Button("Reset to Library Settings") {
                edit { $0.editRegion(index) { $0["surface_settings"] = nil } }
            }.disabled(settings.isEmpty)
        }
    }

    private func changeSurface(_ field: String, to value: StudioValue, index: Int) {
        edit { draft in
            draft.editRegion(index) { region in
                var settings = region["surface_settings"]?.object ?? [:]
                settings[field] = value
                region["surface_settings"] = .object(settings)
            }
        }
    }

    private func chipControls(_ draft: PhoneDesignDraft) -> some View {
        Group {
            chipFace("front", draft: draft)
            chipFace("back", draft: draft)
        }
    }

    private func chipFace(_ side: String, draft: PhoneDesignDraft) -> some View {
        let face = draft.face(side)
        let title = side.capitalized + " center inlay"
        return DisclosureGroup(title) {
            Toggle("Use separate filament", isOn: Binding(get: { face != nil }, set: { use in
                edit { next in
                    next.setFace(side, fields: use ? ["filament": .int(0), "layers": .int(3),
                                                       "diameter_ratio": .double(PhoneDesignDraft.chipCenter)] : nil)
                }
            }))
            if let face {
                let diameter = (face["diameter_ratio"]?.number ?? PhoneDesignDraft.chipCenter) * draft.width
                filamentPicker("Filament", value: face["filament"]?.int ?? 0) { changeFace(side, field: "filament", value: .int($0)) }
                PhoneDesignNumber("Diameter", value: diameter, range: 0.05 * draft.width...0.95 * draft.width, unit: "mm") {
                    changeFace(side, field: "diameter_ratio", value: .double($0 / draft.width))
                }
                Stepper("Depth: \(face["layers"]?.int ?? 3) layers", value: Binding(get: { face["layers"]?.int ?? 3 }, set: {
                    changeFace(side, field: "layers", value: .int($0))
                }), in: 1...max(1, Int(draft.height / draft.layer)))
                Button("Fit Diameter to Groove") { changeFace(side, field: "diameter_ratio", value: .double(PhoneDesignDraft.chipCenter)) }
                Button("Copy to \(side == "front" ? "Back" : "Front")") {
                    edit { $0.setFace(side == "front" ? "back" : "front", fields: face) }
                }
            }
        }
    }

    private func changeFace(_ side: String, field: String, value: StudioValue) {
        edit { draft in
            guard var face = draft.face(side) else { return }
            face[field] = value
            draft.setFace(side, fields: face)
        }
    }

    private func load(_ request: LoadRequest) async {
        guard request.online, let api = studio.api else { return }
        if history == nil, let recoveryURL,
           let data = try? Data(contentsOf: recoveryURL),
           let recovered = try? JSONDecoder().decode(Recovery.self, from: data),
           PhoneDesignDraft(recovered.fields).validStructure {
            history = PhoneDesignHistory(draft: PhoneDesignDraft(recovered.fields))
            baseline = recovered.baseline.map(PhoneDesignDraft.init)
            savedID = recovered.savedID
            savedRevision = recovered.savedRevision
        }
        if history == nil {
            do {
                let draft: PhoneDesignDraft
                switch start {
                case .object(let object, let pattern) where savedID == nil:
                    var model = PhoneDesignDraft(object: object, filaments: filaments)
                    if let pattern, pattern.connection == source {
                        for index in model.regions.indices {
                            model.selectPattern(pattern.key, spec: pattern.fields, region: index)
                        }
                        section = .finish
                    }
                    draft = model
                default:
                    let id: Int
                    if let savedID { id = savedID }
                    else if case .saved(let openedID) = start { id = openedID }
                    else { return }
                    let result: StudioRecord = try await api.read("design/documents/\(id)")
                    guard loadRequest == request, !Task.isCancelled else { return }
                    draft = PhoneDesignDraft(result.fields)
                    savedID = result.recordID
                    savedRevision = result.version
                    baseline = draft
                }
                guard draft.validStructure else { throw StudioAPIError.http(400, "This saved design has invalid region settings.") }
                guard loadRequest == request, !Task.isCancelled else { return }
                history = PhoneDesignHistory(draft: draft)
                repairSelection()
            } catch {
                guard loadRequest == request, !Task.isCancelled else { return }
                issue = error.localizedDescription
                return
            }
        }
        do {
            async let profiles: [StudioRecord] = api.read("surfaces/profiles")
            async let saved: [StudioRecord] = api.read("surfaces/patterns")
            async let collection: [StudioFields] = api.read("surfaces/patterns/collection")
            let result = try await (profiles, saved, collection)
            guard loadRequest == request, !Task.isCancelled else { return }
            surfaces = result.0.filter { $0.text("kind") != "layered_check" && !reference($0).isEmpty }
            layeredChecks = result.0.filter { $0.text("kind") == "layered_check" && !reference($0).isEmpty }
            savedPatterns = result.1.filter { !reference($0).isEmpty }
            studies = result.2
            remainingIssue = nil
        } catch {
            guard loadRequest == request, !Task.isCancelled else { return }
            remainingIssue = "Couldn’t load finishes and patterns. \(error.localizedDescription)"
        }
    }

    private func render(_ request: PreviewRequest) async {
        guard request.online, let fields = request.version, let api = studio.api else {
            loadingPreview = false
            return
        }
        loadingPreview = true
        previewIssue = nil
        do {
            if preview != nil { try await Task.sleep(for: .milliseconds(200)) }
            try Task.checkCancellation()
            let result = try await api.transfer("design/preview", method: "POST", body: JSONEncoder().encode(fields), timeout: 75)
            try Task.checkCancellation()
            guard self.previewRequest == request else { return }
            guard result.response.mimeType == "application/octet-stream", result.data.count >= 8,
                  result.data.count <= 64 * 1024 * 1024 else {
                throw StudioAPIError.http(400, "The design mesh is too large or couldn’t be read.")
            }
            preview = result.data
            loadingPreview = false
        } catch {
            guard !Task.isCancelled, self.previewRequest == request else { return }
            previewIssue = error.localizedDescription
            loadingPreview = false
        }
    }

    private func canSubmit(_ draft: PhoneDesignDraft) -> Bool {
        let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !name.isEmpty && name.unicodeScalars.count <= 80 && draft.validStructure
    }

    private func save(copy: String? = nil) {
        guard var draft = history?.draft, connected, !performingAction, let api = studio.api else { return }
        if let copy { draft.fields["name"] = .string(copy.trimmingCharacters(in: .whitespacesAndNewlines)) }
        guard canSubmit(draft) else { issue = "Enter a name of up to 80 characters."; return }
        var payload = draft.fields
        let path: String
        let method: String
        if copy == nil, let savedID, let savedRevision {
            path = "design/documents/\(savedID)"
            method = "PUT"
            payload["revision"] = .int(savedRevision)
        } else {
            path = "design/documents"
            method = "POST"
        }
        issue = nil
        performingAction = true
        Task {
            defer { performingAction = false }
            do {
                let result: StudioRecord = try await api.write(path, method: method, body: payload)
                guard connected, !Task.isCancelled, let id = result.recordID, let revision = result.version else { return }
                savedID = id
                savedRevision = revision
                baseline = draft
                if copy != nil { history?.commit(draft) }
                persistDraft()
                saved()
            } catch {
                guard studio.connectionID == source, !Task.isCancelled else { return }
                issue = error.localizedDescription
            }
        }
    }

    private nonisolated struct Recovery: Codable {
        let fields: StudioFields
        let baseline: StudioFields?
        let savedID: Int?
        let savedRevision: Int?
    }

    private var recoveryURL: URL? {
        guard studio.connectionID == source, !studio.demo, let key = studio.studioID,
              let identity = UUID(uuidString: key) else { return nil }
        let name: String
        switch start {
        case .saved(let id): name = "saved-\(id)"
        case .object(let object, let pattern):
            let scope = pattern?.key.replacingOccurrences(of: "@", with: "-")
            name = scope.map { "object-\(object.key)-\($0)" } ?? "object-\(object.key)"
        }
        guard name.count <= 100, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else { return nil }
        return URL.applicationSupportDirectory.appending(path: "Design Drafts", directoryHint: .isDirectory)
            .appending(path: identity.uuidString, directoryHint: .isDirectory)
            .appending(path: name + ".json")
    }

    private func persistDraft() {
        guard let recoveryURL, let draft = history?.draft else { return }
        do {
            if draft == baseline {
                if FileManager.default.fileExists(atPath: recoveryURL.path(percentEncoded: false)) {
                    try FileManager.default.removeItem(at: recoveryURL)
                }
            } else {
                let data = try JSONEncoder().encode(Recovery(fields: draft.fields, baseline: baseline?.fields,
                                                             savedID: savedID, savedRevision: savedRevision))
                try FileManager.default.createDirectory(at: recoveryURL.deletingLastPathComponent(), withIntermediateDirectories: true)
                try data.write(to: recoveryURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            }
            draftIssue = nil
        } catch { draftIssue = "Couldn’t keep a local draft. \(error.localizedDescription)" }
    }
}

private struct PhoneDesignNumber: View {
    @Environment(\.locale) private var locale
    @FocusState private var focused: Bool
    @State private var text = ""
    @State private var issue: String?
    let label: String
    let value: Double
    let range: ClosedRange<Double>
    let unit: String
    let apply: (Double) -> Void

    init(_ label: String, value: Double, range: ClosedRange<Double>, unit: String, apply: @escaping (Double) -> Void) {
        self.label = label
        self.value = value
        self.range = range
        self.unit = unit
        self.apply = apply
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text(label)
                Spacer(minLength: 4)
                TextField(label, text: $text)
                    .keyboardType(.numbersAndPunctuation)
                    .focused($focused)
                    .textFieldStyle(.roundedBorder)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                    .frame(minWidth: 78, maxWidth: 94)
                    .onSubmit { commit() }
                if !unit.isEmpty { Text(unit).font(.caption).foregroundStyle(.secondary) }
                if focused {
                    Button("Apply \(label)", systemImage: "checkmark.circle") { commit() }
                        .labelStyle(.iconOnly)
                        .frame(minWidth: 44, minHeight: 44)
                }
            }
            if let issue { PhoneProblem(message: issue) }
        }
        .onChange(of: value, initial: true) {
            text = format(value)
            issue = nil
        }
    }

    private func format(_ amount: Double) -> String {
        amount.formatted(.number.locale(locale).grouping(.never).precision(.fractionLength(0...3)))
    }

    private func commit() {
        let normalized = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: locale.decimalSeparator ?? ".", with: ".")
        guard let next = Double(normalized), range.contains(next) else {
            issue = "Enter a value from \(format(range.lowerBound)) to \(format(range.upperBound))."
            return
        }
        issue = nil
        text = format(value)
        apply(next)
        focused = false
    }
}

private struct PhoneDesignRepeat: View {
    @Environment(\.dismiss) private var dismiss
    let filaments: [StudioRecord]
    let apply: ([Int], Bool) -> Void
    @State private var sequence: [Int]
    @State private var all = false

    init(filaments: [StudioRecord], sequence: [Int], apply: @escaping ([Int], Bool) -> Void) {
        self.filaments = filaments
        self.apply = apply
        _sequence = State(initialValue: sequence)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(sequence.indices, id: \.self) { index in
                        LabeledContent("\(index + 1)", value: filaments.first { $0.recordID == sequence[index] }?.title ?? "Missing filament")
                    }
                    .onDelete { sequence.remove(atOffsets: $0) }
                    .onMove { sequence.move(fromOffsets: $0, toOffset: $1) }
                    Menu("Add Filament", systemImage: "plus") {
                        ForEach(filaments) { filament in
                            Button(filament.title) { if let id = filament.recordID { sequence.append(id) } }
                        }
                    }.disabled(sequence.count >= 48)
                    if !sequence.isEmpty { Button("Clear Repeat") { sequence = [] } }
                } footer: {
                    Text("The sequence repeats around each selected band. You can use the same filament more than once.")
                }
                Toggle("Apply to all bands", isOn: $all)
            }
            .navigationTitle("Repeat Colors")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .primaryAction) {
                    Button("Apply") {
                        apply(sequence, all)
                        dismiss()
                    }
                    .disabled(sequence.contains { id in !filaments.contains { $0.recordID == id } })
                }
            }
        }
    }
}

private struct PhoneDesignExport: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let recipe: StudioFields
    let source: UUID

    private enum Choice: Hashable {
        case geometry
        case standard(String)
        case saved(PhonePrintProfileOption)
    }

    @State private var choice = Choice.geometry
    @State private var standards: [String] = []
    @State private var file: URL?
    @State private var busy = false
    @State private var issue: String?

    private var profiles: [PhonePrintProfileOption] { PhonePrintProfilePicker.options(in: studio) }

    var body: some View {
        NavigationStack {
            Form {
                Picker("Print profile", selection: $choice) {
                    Text("Geometry only").tag(Choice.geometry)
                    ForEach(standards, id: \.self) { model in Text("\(model) · Standard").tag(Choice.standard(model)) }
                    ForEach(profiles) { profile in Text(profile.title).tag(Choice.saved(profile)) }
                    if case .saved(let profile) = choice, !profiles.contains(profile) {
                        Text("Profile changed · Choose again").tag(choice)
                    }
                }
                Button("Share 3MF", systemImage: "square.and.arrow.up") { export() }
                    .disabled(busy || studio.connectionID != source || !studio.online || studio.opening)
                if busy { ProgressView("Preparing 3MF") }
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle("Export 3MF")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $file))
            .task { await loadStandards() }
        }
    }

    private func loadStandards() async {
        guard studio.connectionID == source, let api = studio.api else { return }
        do {
            let presets: StudioProcessPresets = try await api.read("process-presets")
            guard studio.connectionID == source, !Task.isCancelled else { return }
            if presets.projectExport == true {
                standards = StudioProcessPresets.printerModels.filter { !presets.processes(for: $0).isEmpty }
            }
        } catch {
            standards = []
        }
    }

    private func export() {
        guard studio.connectionID == source, studio.online, !studio.opening else { return }
        var fields = recipe
        switch choice {
        case .geometry: break
        case .standard(let model): fields["standard_machine"] = .string(model)
        case .saved(let profile):
            guard profiles.contains(profile) else { issue = PhonePrintProfileSelection.reviewMessage; return }
            fields["print_profile_id"] = .int(profile.id)
            fields["print_profile_version"] = .int(profile.revision)
        }
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do {
                guard studio.connectionID == source else { return }
                let url = try await studio.download("design/export", body: fields, fallback: "design.3mf")
                guard studio.connectionID == source else { return }
                file = url
            } catch {
                if studio.connectionID == source { issue = error.localizedDescription }
            }
        }
    }
}
