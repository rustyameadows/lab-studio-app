import SwiftUI
import PhotosUI
import ImageIO
import UniformTypeIdentifiers

struct PhoneSurfaces: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var editing = false
    @State private var comparing = false

    private var finishes: [StudioRecord] { studio.records("surface-profiles") }
    private var comparableFinishes: [StudioRecord] { PhoneSurfacePlate.selectableFinishes(finishes) }

    var body: some View {
        List {
            if finishes.isEmpty {
                ContentUnavailableView("No surface finishes", systemImage: "square.3.layers.3d",
                                       description: Text("Create a print recipe to start the library."))
            }
            if !comparableFinishes.isEmpty {
                Section {
                    Button("Compare finishes", systemImage: "square.stack.3d.up") { comparing = true }
                        .disabled(!studio.online || studio.opening || !studio.records("filaments").contains { $0.recordID != nil })
                }
            }
            ForEach(finishes) { profile in
                NavigationLink {
                    PhoneSurfaceDetail(original: profile)
                } label: {
                    HStack(spacing: 14) {
                        Image(systemName: PhoneSurfaceTexture(profile).symbol)
                            .font(.title2)
                            .frame(width: 46, height: 46)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(profile.title).font(.headline)
                            Text(PhoneSurfaceTexture(profile).summary)
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 3)
                }
            }
        }
        .navigationTitle("Surface Library")
        .refreshable { await studio.refresh(force: true) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New finish", systemImage: "plus") { editing = true }
                    .disabled(!studio.hasStudio)
            }
        }
        .sheet(isPresented: $editing) { PhoneSurfaceEditor(original: nil) }
        .sheet(isPresented: $comparing) { PhoneSurfacePlate(initialFinishes: comparableFinishes) }
    }
}

private enum PhoneSurfacePattern: String, CaseIterable {
    case smooth, bumps, stipple, ribs, knurl, weave
    case layeredCheck = "layered_check"

    var title: String {
        switch self {
        case .weave: "Basket Weave"
        case .layeredCheck: "Layered Check"
        default: rawValue.capitalized
        }
    }

    var symbol: String {
        switch self {
        case .smooth: "square"
        case .bumps: "circle.grid.3x3"
        case .stipple: "circle.dotted"
        case .ribs: "line.3.horizontal"
        case .knurl: "square.grid.3x3"
        case .weave: "square.grid.3x3"
        case .layeredCheck: "square.grid.2x2.fill"
        }
    }

    var requiresNewerHost: Bool { self == .weave || self == .layeredCheck }
    var hasRelief: Bool { self != .smooth && self != .layeredCheck }

    static func supportsRegionSettings(in finishes: [StudioRecord]) -> Bool {
        finishes.contains { Self(rawValue: $0.text("kind"))?.requiresNewerHost == true }
    }

    var roles: [PhoneSurfaceRole] {
        switch self {
        case .smooth: []
        case .weave, .layeredCheck: [.ground, .warp, .weft]
        default: [.ground, .relief, .crest]
        }
    }

    func title(for role: PhoneSurfaceRole) -> String {
        switch role {
        case .ground: return requiresNewerHost ? "Ground" : "Base"
        case .warp: return self == .layeredCheck ? "Column" : "Warp"
        case .weft: return self == .layeredCheck ? "Band" : "Weft"
        case .relief:
            switch self {
            case .bumps: return "Bumps"
            case .stipple: return "Stipple"
            case .ribs: return "Ribs"
            case .knurl: return "Diamonds"
            default: return "Relief"
            }
        case .crest:
            switch self {
            case .bumps: return "Bump tops"
            case .ribs: return "Rib tops"
            default: return "Peaks"
            }
        }
    }
}

private enum PhoneSurfaceRole: String {
    case ground, warp, weft, relief, crest

    var overrideField: String { rawValue + "_id" }
}

private struct PhoneSurfaceTexture {
    let record: StudioRecord

    init(_ record: StudioRecord) { self.record = record }

    var pattern: PhoneSurfacePattern? { PhoneSurfacePattern(rawValue: record.text("kind")) }
    var title: String { pattern?.title ?? "Texture" }
    var symbol: String { pattern?.symbol ?? "square.3.layers.3d" }

    var summary: String {
        if pattern == .layeredCheck, let layers = record.fields["band_layers"]?.int {
            return "\(title) · \(layers) layers per band"
        }
        guard pattern?.hasRelief == true, let height = record.fields["height"]?.number else { return title }
        return title + " · " + height.formatted(.number.precision(.fractionLength(0...3))) + " mm relief"
    }

    func filament(for role: PhoneSurfaceRole) -> Int? { record.fields["bindings"]?.object?[role.rawValue]?.int }
}

private struct PhoneSurfaceTileMaterials {
    let base: String
    let parts: [String]

    init(_ tile: StudioFields) {
        let ground = tile["filament"]?.object?["color"]?.string ?? "#aea392"
        base = ground
        // STL material tags are one-based and retain the printed role order.
        if let yarns = tile["yarns"]?.object {
            parts = [ground, yarns["warp"]?.object?["color"]?.string ?? ground,
                     yarns["weft"]?.object?["color"]?.string ?? ground]
        } else if let accents = tile["accents"]?.object {
            let relief = accents["relief"]?.object?["color"]?.string ?? ground
            parts = [ground, relief, accents["crest"]?.object?["color"]?.string ?? relief]
        } else {
            parts = []
        }
    }
}

private struct PhoneSurfaceViewport: View {
    let resource: String
    let bodyFields: StudioFields
    let subject: String
    let color: String
    let modelHeight: CGFloat
    var showsSection = true
    var colors: [String] = []
    @State private var camera = StudioSTLCamera.orbit
    @State private var mesh: Data?
    @State private var meshRevision = 0
    @State private var section: StudioSurfaceSection?
    @State private var measurementFailed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            model
            cameraPicker
            centerSection
        }
        .task(id: meshRevision) {
            guard let mesh else { return }
            let measured = await StudioSurfaceSection.measure(mesh)
            guard !Task.isCancelled else { return }
            section = measured
            measurementFailed = measured == nil
        }
    }

    private var model: some View {
        let listener: ((Data?) -> Void)? = showsSection ? { receiveMesh($0) } : nil
        return PhoneMeshStage(resource: resource, bodyFields: bodyFields, subject: subject, color: color,
                              colors: colors, camera: camera, onMeshChange: listener)
            .frame(height: modelHeight)
    }

    private var cameraPicker: some View {
        Picker("Camera view", selection: $camera) {
            ForEach([StudioSTLCamera.orbit, .top, .front]) { view in
                Text(view.title).tag(view)
            }
        }
        .pickerStyle(.segmented)
    }

    @ViewBuilder private var centerSection: some View {
        if let section {
            PhoneSurfaceSectionChart(section: section)
        } else if showsSection && mesh != nil {
            LabeledContent("Center section", value: measurementFailed ? "Measurement unavailable" : "Measuring relief")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private func receiveMesh(_ data: Data?) {
        mesh = data
        section = nil
        measurementFailed = false
        meshRevision &+= 1
    }
}

private struct PhoneSurfaceSectionChart: View {
    let section: StudioSurfaceSection
    @State private var x = StudioSurfaceSection.center

    private var measurement: String {
        let distance = x.formatted(.number.precision(.fractionLength(1)))
        let relief = section.relief(at: x).formatted(.number.precision(.fractionLength(2)))
        return "X \(distance) mm · Relief \(relief) mm"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Center section").font(.subheadline.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Spacer()
                Text("Y 21 mm").foregroundStyle(.secondary)
            }
            HStack(alignment: .top, spacing: 6) {
                VStack(alignment: .trailing) {
                    Text("1.8 mm")
                    Spacer(minLength: 0)
                    Text("0 mm")
                }
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
                GeometryReader { bounds in
                    Canvas { context, size in
                        drawChart(in: &context, size: size)
                    }
                    .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 7))
                    .contentShape(Rectangle())
                    .simultaneousGesture(DragGesture(minimumDistance: 0).onChanged { drag in
                        if abs(drag.translation.width) >= abs(drag.translation.height) {
                            select(Double(drag.location.x / max(1, bounds.size.width)) * StudioSurfaceSection.width)
                        }
                    })
                    .accessibilityHidden(true)
                }
            }
            .frame(height: 75)
            Text(measurement).monospacedDigit()
        }
        .font(.caption)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Measure center section")
        .accessibilityValue(measurement)
        .accessibilityHint("Adjust the X position along the surface at Y 21 millimeters.")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: select(x + 0.5)
            case .decrement: select(x - 0.5)
            @unknown default: break
            }
        }
    }

    private func select(_ position: Double) {
        let tenthMillimeter = (position * 10).rounded() / 10
        x = min(StudioSurfaceSection.width, max(0, tenthMillimeter))
    }

    private func drawChart(in context: inout GraphicsContext, size: CGSize) {
        let baseline = size.height - 4
        func location(x: Double, relief: Double) -> CGPoint {
            let position = x / StudioSurfaceSection.width * size.width
            let height = CGFloat(relief / StudioSurfaceSection.maximumRelief) * (size.height - 8)
            return CGPoint(x: position, y: baseline - min(size.height - 8, height))
        }

        var line = Path()
        line.addLines(section.points.map { location(x: $0.x, relief: $0.relief) })
        var area = line
        area.addLine(to: CGPoint(x: size.width, y: baseline))
        area.addLine(to: CGPoint(x: 0, y: baseline))
        area.closeSubpath()
        context.fill(area, with: .color(PhoneColor.accent.opacity(0.16)))
        context.stroke(line, with: .color(PhoneColor.accent), lineWidth: 1.5)

        let marker = location(x: x, relief: section.relief(at: x))
        var guide = Path()
        guide.move(to: CGPoint(x: marker.x, y: 4))
        guide.addLine(to: CGPoint(x: marker.x, y: baseline))
        context.stroke(guide, with: .color(PhoneColor.ink), style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
        let ring = Path(ellipseIn: CGRect(x: marker.x - 3, y: marker.y - 3, width: 6, height: 6))
        context.fill(ring, with: .color(PhoneColor.ink))
    }
}

private struct PhoneSurfaceDetail: View {
    @Environment(PhoneStudio.self) private var studio
    let original: StudioRecord
    @State private var presented: Destination?
    @State private var sampleIssue: String?
    @State private var sampleToken = 0

    private struct SampleRequest: Equatable {
        let profile: Int?
        let connection: UUID
        let online: Bool
        let cursor: Int?
        let attempt: Int
    }

    private enum Destination: Identifiable {
        case edit, plate
        case stencil(PhoneSurfaceApplySelection)
        case observation(String)

        var id: String {
            switch self {
            case .edit: "edit"
            case .plate: "plate"
            case .stencil: "stencil"
            case .observation(let code): code
            }
        }
    }

    private var profile: StudioRecord { studio.records("surface-profiles").first { $0.id == original.id } ?? original }
    private var validRevision: Bool { profile.recordID != nil && profile.version != nil && !profile.flag("pending") }
    private var chartFields: StudioFields { profile.fields }
    private var sampleRequest: SampleRequest {
        SampleRequest(profile: profile.recordID, connection: studio.connectionID, online: studio.online,
                      cursor: studio.surfaceSampleCursor, attempt: sampleToken)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                PhoneSurfaceViewport(resource: "surfaces/preview", bodyFields: chartFields, subject: profile.id,
                                     color: "#aea392", modelHeight: 276,
                                     showsSection: PhoneSurfaceTexture(profile).pattern != .layeredCheck)
                HStack {
                    Label(PhoneSurfaceTexture(profile).summary, systemImage: "square.3.layers.3d")
                        .font(.subheadline)
                    Spacer()
                    if let revision = profile.version {
                        Text("Revision \(revision)").font(.caption).foregroundStyle(.secondary)
                    }
                }
                if !profile.text("description").isEmpty { Text(profile.text("description")) }
                Button("Prepare test plate", systemImage: "square.stack.3d.up") { presented = .plate }
                    .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill).controlSize(.large)
                    .disabled(!validRevision || !studio.online || studio.records("filaments").isEmpty)
                DisclosureGroup("Print recipe") {
                    VStack(spacing: 10) {
                        displayValue("Pitch", field: "pitch", unit: "mm")
                        displayValue("Orientation", field: "angle", unit: "°")
                        displayValue("Suggested nozzle", field: "nozzle", unit: "mm")
                        displayValue("Layer height", field: "layer", unit: "mm")
                        displayValue("Minimum wall", field: "wall", unit: "mm")
                        if !profile.text("notes").isEmpty {
                            Text(profile.text("notes")).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .padding(.top, 6)
                }
                Divider()
                history
            }
            .padding(20)
        }
        .navigationTitle(profile.title)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("Edit finish", systemImage: "square.and.pencil") { presented = .edit }
                        .disabled(profile.flag("pending"))
                    if PhoneSurfaceTexture(profile).pattern != .layeredCheck {
                        Button("Apply to STL", systemImage: "square.and.arrow.up.on.square") {
                            guard studio.online, !studio.opening,
                                  let selection = PhoneSurfaceApplySelection(profile: profile, connectionID: studio.connectionID,
                                                                             studioID: studio.studioID, origin: studio.api?.origin) else { return }
                            presented = .stencil(selection)
                        }
                        .disabled(!studio.online || studio.opening || !validRevision)
                    }
                } label: {
                    Label("Finish actions", systemImage: "ellipsis.circle")
                }
            }
        }
        .sheet(item: $presented, onDismiss: { sampleToken &+= 1 }) { action in
            switch action {
            case .edit: PhoneSurfaceEditor(original: profile)
            case .plate: PhoneSurfacePlate(profile: profile)
            case .stencil(let selection): PhoneSurfaceApply(selection: selection)
            case .observation(let code): PhoneSurfaceObservation(code: code)
            }
        }
        .task(id: sampleRequest) { [sampleRequest] in await loadSamples(sampleRequest) }
        .refreshable {
            await studio.refresh(force: true)
            await loadSamples(sampleRequest)
        }
    }

    @ViewBuilder private var history: some View {
        if let id = profile.recordID {
            let samples = studio.surfaceSamples(for: id)
            VStack(alignment: .leading, spacing: 12) {
                Text("Prepared samples").font(.headline)
                if let sampleIssue {
                    PhoneProblem(message: sampleIssue)
                } else if samples?.isEmpty == true {
                    Text("Share a test plate to record printed samples here.")
                        .font(.subheadline).foregroundStyle(.secondary)
                } else if samples == nil, studio.online {
                    ProgressView("Loading prepared samples")
                } else if samples == nil {
                    Text("Open this finish while connected to keep its sample history available offline.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                if let samples {
                    ForEach(samples.compactMap { $0["code"]?.string }, id: \.self) { code in
                        if let sample = samples.first(where: { $0["code"]?.string == code }) {
                            DisclosureGroup {
                                sampleResults(sample, code: code)
                            } label: {
                                VStack(alignment: .leading) {
                                    Text(sample["filament"]?.object?["name"]?.string ?? "Test tile")
                                    Text(code).font(.caption.monospaced()).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private func sampleResults(_ sample: StudioFields, code: String) -> some View {
        let results = sample["results"]?.array?.compactMap(\.object).map(StudioRecord.init) ?? []
        ForEach(results) { result in
            VStack(alignment: .leading, spacing: 7) {
                if result.flag("favorite") { Label("Favorite", systemImage: "star.fill").font(.caption) }
                if !result.text("notes").isEmpty { Text(result.text("notes")) }
                if result.flag("has_photo") || result.fields["has_photo"]?.int == 1,
                   let id = result.recordID {
                    PhoneStudioPhoto(resource: "surfaces/results/\(id)/photo") { phase in
                        if let image = phase.image { image.resizable().scaledToFit().frame(maxHeight: 140) }
                    }
                }
                if !result.text("created").isEmpty {
                    Text(result.text("created").prefix(10)).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 5)
        }
        Button("Record printed sample", systemImage: "plus") { presented = .observation(code) }
            .padding(.top, 6)
            .disabled(!studio.online)
    }

    @ViewBuilder private func displayValue(_ name: String, field: String, unit: String) -> some View {
        if let value = profile.fields[field]?.number {
            LabeledContent(name, value: value.formatted(.number.precision(.fractionLength(0...3))) + " " + unit)
        }
    }

    private func loadSamples(_ request: SampleRequest) async {
        guard !Task.isCancelled, request == sampleRequest else { return }
        sampleIssue = nil
        guard request.online, let id = request.profile else { return }
        do {
            try await studio.refreshSurfaceSamples(for: id)
        } catch where !Task.isCancelled && request == sampleRequest { sampleIssue = error.localizedDescription }
        catch {}
    }
}

private struct PhoneSurfaceEditor: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let original: StudioRecord?
    @State private var fields: StudioFields
    @State private var saving = false
    @State private var issue: String?

    init(original: StudioRecord?) {
        self.original = original
        _fields = State(initialValue: original?.fields ?? [
            "name": .string(""), "kind": .string("bumps"), "height": .double(0.32),
            "pitch": .double(1.8), "angle": .int(0), "seed": .int(17),
            "description": .string(""), "notes": .string(""), "layer": .double(0.16),
            "nozzle": .double(0.4), "wall": .double(1.2),
        ])
    }

    private var pattern: PhoneSurfacePattern? {
        fields["kind"]?.string.flatMap(PhoneSurfacePattern.init(rawValue:))
    }
    private var canEditRegions: Bool {
        pattern?.requiresNewerHost == true || PhoneSurfacePattern.supportsRegionSettings(in: studio.records("surface-profiles"))
    }
    private var filaments: [StudioRecord] { studio.records("filaments").filter { $0.recordID != nil } }
    private var bandLayers: Int { min(80, max(4, fields["band_layers"]?.int ?? 39)) }
    private var maximumEdgeLayers: Int { (bandLayers - 2) / 2 }
    private var edgeLayers: Int { min(maximumEdgeLayers, max(1, fields["edge_layers"]?.int ?? 4)) }
    private var colorStops: (relief: Int, crest: Int) {
        if let stops = fields["color_stops"]?.array?.compactMap(\.int), stops.count == 2,
           1 <= stops[0], stops[0] < stops[1], stops[1] <= 99 { return (stops[0], stops[1]) }
        return (18, 62)
    }
    private var draft: StudioFields {
        var result = fields
        if let pattern, let bindings = fields["bindings"]?.object {
            let active = Set(pattern.roles.map(\.rawValue))
            result["bindings"] = .object(bindings.filter { active.contains($0.key) })
        }
        return result
    }
    private var preview: StudioFields {
        var request = draft
        if (request["name"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            request["name"] = .string("Untitled finish")
        }
        return request
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    PhoneSurfaceViewport(resource: "surfaces/preview", bodyFields: preview, subject: "surface-draft",
                                         color: "#aea392", modelHeight: 220, showsSection: pattern != .layeredCheck)
                }
                Section("Finish") {
                    TextField("Name", text: text("name"))
                    Picker("Pattern", selection: text("kind")) {
                        if let value = fields["kind"]?.string, pattern == nil { Text("Current pattern").tag(value) }
                        ForEach(PhoneSurfacePattern.allCases.filter { canEditRegions || !$0.requiresNewerHost }, id: \.self) {
                            Text($0.title).tag($0.rawValue)
                        }
                    }
                    if pattern?.hasRelief == true {
                        PhoneNumberField("Relief", value: number("height", fallback: 0.32), unit: "mm")
                        PhoneNumberField("Pitch", value: number("pitch", fallback: 1.8), unit: "mm")
                        PhoneNumberField("Orientation", value: number("angle", fallback: 0), unit: "°")
                    }
                    if pattern == .stipple {
                        LabeledContent("Seed") {
                            TextField("Seed", value: Binding(get: { fields["seed"]?.int ?? 17 },
                                                             set: { fields["seed"] = .int($0) }), format: .number.grouping(.never))
                                .multilineTextAlignment(.trailing)
                                #if os(iOS)
                                .keyboardType(.numberPad)
                                #endif
                        }
                    }
                    if pattern == .weave {
                        PhoneNumberField("Ribbon width", value: number("band_width", fallback: 60), unit: "%")
                    }
                    if pattern == .layeredCheck {
                        PhoneNumberField("Pitch", value: number("pitch", fallback: 7.8), unit: "mm")
                        Stepper("Layers per band · \(bandLayers)", value: Binding(get: { bandLayers }, set: { layers in
                            let retainedEdge = min(edgeLayers, (layers - 2) / 2)
                            fields["band_layers"] = .int(layers)
                            fields["edge_layers"] = .int(retainedEdge)
                        }), in: 4...80)
                        Stepper("Layers per edge · \(edgeLayers)", value: Binding(get: { edgeLayers }, set: {
                            fields["edge_layers"] = .int($0)
                        }), in: 1...maximumEdgeLayers)
                        Text("Use the desktop Surface library to paint individual lines.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if canEditRegions, let pattern, !pattern.roles.isEmpty { filamentRegionSection(pattern) }
                Section("Print recipe") {
                    PhoneNumberField("Layer height", value: number("layer", fallback: 0.16), unit: "mm")
                    PhoneNumberField("Nozzle", value: number("nozzle", fallback: 0.4), unit: "mm")
                    PhoneNumberField("Minimum wall", value: number("wall", fallback: 1.2), unit: "mm")
                    TextField("Description", text: text("description"), axis: .vertical)
                    TextField("Notes", text: text("notes"), axis: .vertical)
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle(original == nil ? "New Finish" : "Edit Finish")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(saving ||
                        text("name").wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .interactiveDismissDisabled(saving)
        .onChange(of: pattern) { _, next in
            if next?.hasRelief == true, fields["height"]?.number == 0 {
                fields["height"] = .double(0.32)
            }
            if next == .layeredCheck, !(0.12...0.28).contains(fields["layer"]?.number ?? 0.2) {
                fields["layer"] = .double(0.2)
            }
        }
    }

    private func filamentRegionSection(_ pattern: PhoneSurfacePattern) -> some View {
        Section("Color regions") {
            ForEach(pattern.roles, id: \.self) { role in
                let choice = binding(for: role)
                Picker(pattern.title(for: role), selection: choice) {
                    Text("Use default").tag(nil as Int?)
                    if let id = choice.wrappedValue, !filaments.contains(where: { $0.recordID == id }) {
                        Text("Choose a replacement").tag(id as Int?)
                    }
                    ForEach(filaments) { spool in Text(spool.title).tag(spool.recordID) }
                }
            }
            if !pattern.requiresNewerHost {
                Stepper("Relief begins · \(colorStops.relief)%", value: Binding(get: { colorStops.relief }, set: {
                    fields["color_stops"] = .array([.int($0), .int(colorStops.crest)])
                }), in: 1...(colorStops.crest - 1))
                Stepper("Peaks begin · \(colorStops.crest)%", value: Binding(get: { colorStops.crest }, set: {
                    fields["color_stops"] = .array([.int(colorStops.relief), .int($0)])
                }), in: (colorStops.relief + 1)...99)
            }
        }
    }

    private func binding(for role: PhoneSurfaceRole) -> Binding<Int?> {
        Binding {
            fields["bindings"]?.object?[role.rawValue]?.int
        } set: { id in
            var values = fields["bindings"]?.object ?? [:]
            values[role.rawValue] = id.map(StudioValue.int)
            fields["bindings"] = .object(values)
        }
    }

    private func text(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.string ?? "" }, set: { fields[key] = .string($0) })
    }

    private func number(_ key: String, fallback: Double) -> Binding<Double> {
        Binding(get: { fields[key]?.number ?? fallback }, set: { fields[key] = .double($0) })
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            try await studio.save(collection: "surface-profiles", record: original, fields: draft)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private struct PhoneSurfacePlate: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let profile: StudioRecord?
    @State private var mode: Mode
    @State private var primary: Int?
    @State private var nextFilaments: Set<Int> = []
    @State private var filamentOverrides: [PhoneSurfaceRole: Int] = [:]
    @State private var nextFinishes: Set<String>
    @State private var printProfile = PhonePrintProfileSelection()
    @State private var standardMachine: StandardMachine?
    @State private var variant: String?
    @State private var plan: Plan?
    @State private var previewAttempt = 0
    @State private var previewIssue: String?
    @State private var busy = false
    @State private var issue: String?
    @State private var file: URL?

    init(profile: StudioRecord? = nil, initialFinishes: [StudioRecord] = []) {
        self.profile = profile
        _mode = State(initialValue: profile == nil ? .profiles : .single)
        _nextFinishes = State(initialValue: Set(initialFinishes.prefix(6).map(\.id)))
    }

    static func selectableFinishes(_ rows: [StudioRecord]) -> [StudioRecord] {
        rows.filter { $0.recordID != nil && $0.version != nil && !$0.flag("pending") }
    }

    private enum StandardMachine: String, CaseIterable {
        case p1s = "P1S"
        case p2s = "P2S"
    }

    private enum PrintChoice: Hashable {
        case portable, standard(StandardMachine), saved(PhonePrintProfileOption), unavailable
    }

    private enum Mode: String, CaseIterable {
        case single, relief, filaments, profiles
        var title: String {
            switch self {
            case .single: "Single finish"
            case .relief: "Compare relief depths"
            case .filaments: "Compare filaments"
            case .profiles: "Compare finishes"
            }
        }
    }
    private struct Plan {
        let key: PreviewKey
        let samples: [StudioFields]

        var codes: [StudioValue] { samples.compactMap { $0["code"] } }
    }

    private struct PreviewKey: Equatable {
        let connectionID: UUID
        let studioID: String?
        let input: StudioFields
        let filamentRevisions: [Int]
        let attempt: Int
    }

    private var filaments: [StudioRecord] { studio.records("filaments").filter { $0.recordID != nil } }
    private var printProfiles: [PhonePrintProfileOption] { PhonePrintProfilePicker.options(in: studio) }
    private var isSampler: Bool { profile == nil }
    private var finishLimit: Int { isSampler ? 6 : 5 }
    private var alternatives: [StudioRecord] {
        Self.selectableFinishes(studio.records("surface-profiles")).filter { $0.id != profile?.id }
    }
    private var activeFinishes: [StudioRecord] {
        let anchor = profile.map { [$0] } ?? []
        return mode == .profiles ? anchor + alternatives.filter { nextFinishes.contains($0.id) } : anchor
    }
    private var checkLayerHeight: String? {
        let heights = Set(activeFinishes.compactMap { finish in
            PhoneSurfaceTexture(finish).pattern == .layeredCheck ? finish.fields["layer"]?.number : nil
        })
        guard heights.count == 1, let height = heights.first else { return nil }
        return height.formatted(.number.precision(.fractionLength(2)))
    }
    private var materialRoles: [PhoneSurfaceRole] {
        guard mode != .profiles, let profile, let pattern = PhoneSurfaceTexture(profile).pattern,
              pattern.requiresNewerHost || PhoneSurfacePattern.supportsRegionSettings(in: studio.records("surface-profiles"))
        else { return [] }
        return Array(pattern.roles.dropFirst())
    }
    private var selectedFilaments: [Int] {
        guard let primary else { return [] }
        let extra = mode == .filaments ? nextFilaments.subtracting([primary]).sorted() : []
        return [primary] + extra
    }
    private var relevantFilaments: Set<Int> {
        var ids = Set(selectedFilaments)
        for finish in activeFinishes {
            let texture = PhoneSurfaceTexture(finish)
            guard let pattern = texture.pattern else { continue }
            for role in pattern.roles.dropFirst() {
                let override = materialRoles.contains(role) ? filamentOverrides[role] : nil
                if let id = override ?? texture.filament(for: role), id > 0 { ids.insert(id) }
            }
        }
        return ids
    }
    private var waitingForFilaments: Bool {
        let ids = relevantFilaments
        return filaments.contains { spool in spool.flag("pending") && spool.recordID.map(ids.contains) == true }
    }
    private var previewKey: PreviewKey? {
        guard studio.online, !studio.opening, !waitingForFilaments else { return nil }
        let selected = selectedFilaments
        let versions = Dictionary(uniqueKeysWithValues: filaments.compactMap { row -> (Int, Int)? in
            guard let id = row.recordID, let revision = row.version else { return nil }
            return (id, revision)
        })
        guard !selected.isEmpty, selected.allSatisfy({ versions[$0] != nil }) else { return nil }
        let revisions = relevantFilaments.sorted().map { versions[$0] ?? 0 }
        var input: StudioFields = ["mode": .string(mode.rawValue), "filaments": .array(selected.map(StudioValue.int))]
        for role in materialRoles {
            if let id = filamentOverrides[role] { input[role.overrideField] = .int(id) }
        }
        if mode == .profiles {
            let finishes = activeFinishes
            guard !finishes.isEmpty else { return nil }
            input["profiles"] = .array(finishes.compactMap { row in
                guard let id = row.recordID, let revision = row.version else { return nil }
                return .object(["id": .int(id), "revision": .int(revision)])
            })
        } else {
            guard let profileID = profile?.recordID, let revision = profile?.version else { return nil }
            input["id"] = .int(profileID)
            input["revision"] = .int(revision)
        }
        return PreviewKey(connectionID: studio.connectionID, studioID: studio.studioID, input: input,
                          filamentRevisions: revisions, attempt: previewAttempt)
    }
    private var currentPlan: Plan? {
        guard let plan, plan.key == previewKey else { return nil }
        return plan
    }

    var body: some View {
        NavigationStack {
            Form {
                previewSection
                Section(profile?.title ?? "Finishes") {
                    if let profile {
                        Picker("Layout", selection: $mode) {
                            ForEach(Mode.allCases.filter { $0 != .relief || PhoneSurfaceTexture(profile).pattern?.hasRelief == true }, id: \.self) {
                                Text($0.title).tag($0)
                            }
                        }
                    }
                    Picker("Filament", selection: $primary) {
                        if primary == nil { Text("Choose a filament").tag(nil as Int?) }
                        ForEach(filaments) { spool in Text(spool.title).tag(spool.recordID) }
                    }
                    if let profile, let pattern = PhoneSurfaceTexture(profile).pattern {
                        ForEach(materialRoles, id: \.self) { role in materialPicker(role, in: pattern, profile: profile) }
                    }
                    if mode == .filaments {
                        ForEach(filaments.filter { $0.recordID != primary }) { spool in
                            if let id = spool.recordID {
                                Toggle(spool.title, isOn: Binding(get: { nextFilaments.contains(id) }, set: { enabled in
                                    if enabled { nextFilaments.insert(id) } else { nextFilaments.remove(id) }
                                }))
                                .disabled(nextFilaments.count >= 2 && !nextFilaments.contains(id))
                            }
                        }
                    }
                    if mode == .profiles {
                        if isSampler && nextFinishes.isEmpty {
                            Text("Choose one to six finishes.").foregroundStyle(.secondary)
                        }
                        ForEach(alternatives) { finish in
                            Toggle(finish.title, isOn: Binding(get: { nextFinishes.contains(finish.id) }, set: { enabled in
                                if enabled { nextFinishes.insert(finish.id) } else { nextFinishes.remove(finish.id) }
                            }))
                            .disabled(nextFinishes.count >= finishLimit && !nextFinishes.contains(finish.id))
                        }
                    }
                    printProfilePicker
                }
                .disabled(busy)
                Section {
                    Button("Share 3MF", systemImage: "square.and.arrow.up") { Task { await export() } }
                        .disabled(currentPlan == nil || !studio.online || busy || printProfile.needsReview(using: printProfiles))
                }
                if let previewIssue, previewKey != nil {
                    Section {
                        Text(previewIssue).foregroundStyle(.red)
                        Button("Refresh preview") { previewAttempt &+= 1 }
                    }
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle(isSampler ? "Compare finishes" : "Test Plate")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $file))
        }
        .onChange(of: filaments.compactMap(\.recordID), initial: true) { _, ids in
            if primary.map(ids.contains) != true {
                if let ground = profile.flatMap({ PhoneSurfaceTexture($0).filament(for: .ground) }) {
                    primary = ids.contains(ground) ? ground : nil
                } else {
                    primary = ids.first
                }
            }
            nextFilaments.formIntersection(ids)
        }
        .onChange(of: primary) { if let primary { nextFilaments.remove(primary) } }
        .onChange(of: alternatives.map(\.id)) { _, ids in nextFinishes.formIntersection(ids) }
        .task(id: previewKey) { [previewKey] in
            await prepare(previewKey)
        }
    }

    private func materialPicker(_ role: PhoneSurfaceRole, in pattern: PhoneSurfacePattern, profile: StudioRecord) -> some View {
        let saved = PhoneSurfaceTexture(profile).filament(for: role)
        let savedFilament = filaments.first { $0.recordID == saved }
        let defaultLabel: String
        if let savedFilament {
            defaultLabel = "Finish setting · \(savedFilament.title)"
        } else {
            defaultLabel = saved == nil ? "Use finish setting" : "Choose a replacement"
        }
        return Picker(pattern.title(for: role), selection: Binding(get: { filamentOverrides[role] }, set: {
            filamentOverrides[role] = $0
        })) {
            Text(defaultLabel).tag(nil as Int?)
            if role == .relief { Text("Same as base").tag(0 as Int?) }
            if role == .crest { Text("Same as \(pattern.title(for: .relief).lowercased())").tag(0 as Int?) }
            if let id = filamentOverrides[role], id > 0, !filaments.contains(where: { $0.recordID == id }) {
                Text("Filament unavailable").tag(id as Int?)
            }
            ForEach(filaments) { spool in Text(spool.title).tag(spool.recordID) }
        }
    }

    private var profileChoice: Binding<PrintChoice> {
        Binding {
            if printProfile.needsReview(using: printProfiles) { return .unavailable }
            if let standardMachine { return .standard(standardMachine) }
            return printProfile.choice.map(PrintChoice.saved) ?? .portable
        } set: { item in
            switch item {
            case .portable:
                standardMachine = nil
                printProfile.select(nil)
            case .standard(let machine):
                standardMachine = machine
                printProfile.select(nil)
            case .saved(let profile):
                standardMachine = nil
                printProfile.select(profile)
            case .unavailable:
                break
            }
        }
    }

    @ViewBuilder private var printProfilePicker: some View {
        Picker("Print profile", selection: profileChoice) {
            Text("Portable geometry").tag(PrintChoice.portable)
            ForEach(StandardMachine.allCases, id: \.self) { machine in
                let process = checkLayerHeight.map { "\($0) mm" } ?? "Standard 0.20 mm"
                Text("\(machine.rawValue) · \(process)").tag(PrintChoice.standard(machine))
            }
            if printProfile.needsReview(using: printProfiles) {
                Text("Select a profile again").tag(PrintChoice.unavailable)
            }
            ForEach(printProfiles) { profile in
                Text(profile.title).tag(PrintChoice.saved(profile))
            }
        }
        .pickerStyle(.menu)
        if profileChoice.wrappedValue == .portable, let checkLayerHeight {
            Text("Use \(checkLayerHeight) mm for the first and subsequent layers in the slicer.")
                .font(.footnote).foregroundStyle(.secondary)
        }
        if printProfile.needsReview(using: printProfiles) {
            PhoneProblem(message: PhonePrintProfileSelection.reviewMessage)
            Button("Refresh print profiles", systemImage: "arrow.clockwise") {
                Task { await studio.refresh(force: true) }
            }
        }
    }

    @ViewBuilder private var previewSection: some View {
        if let plan = currentPlan,
           let tile = plan.samples.first(where: { $0["code"]?.string == variant }) ?? plan.samples.first,
           let code = tile["code"]?.string {
            Section {
                var request = plan.key.input
                let _ = request.updateValue(.string(code), forKey: "code")
                let materials = PhoneSurfaceTileMaterials(tile)
                PhoneSurfaceViewport(resource: "surfaces/tile-preview", bodyFields: request, subject: code,
                                     color: materials.base, modelHeight: 210, showsSection: false, colors: materials.parts)
                if plan.samples.count > 1 {
                    Picker("Preview sample", selection: $variant) {
                        ForEach(plan.samples.compactMap { $0["code"]?.string }, id: \.self) { code in
                            if let entry = plan.samples.first(where: { $0["code"]?.string == code }) {
                                Text(tileLabel(entry)).tag(code as String?)
                            }
                        }
                    }
                }
            }
        } else if previewKey != nil && previewIssue == nil {
            Section { ProgressView("Preparing samples") }
        } else if studio.online && waitingForFilaments {
            Section { Text("Waiting for the selected filament changes to sync.").foregroundStyle(.secondary) }
        }
    }

    private func tileLabel(_ tile: StudioFields) -> String {
        let material = tile["filament"]?.object?["name"]?.string ?? "Sample"
        let finish = tile["profile"]?.object?["name"]?.string ?? "Finish"
        let height = tile["height"]?.number?.formatted(.number.precision(.fractionLength(0...3))) ?? "0"
        switch mode {
        case .profiles: return finish
        case .filaments: return material
        case .relief: return height + " mm"
        case .single: return finish
        }
    }

    private func prepare(_ key: PreviewKey?) async {
        guard !Task.isCancelled, key == previewKey else { return }
        previewIssue = nil
        guard let key, let api = studio.api else {
            plan = nil
            return
        }
        do {
            try await Task.sleep(for: .milliseconds(180))
            guard key == previewKey else { return }
            let rows: [StudioFields] = try await api.write("surfaces/plan", method: "POST", body: key.input)
            guard !Task.isCancelled, key == previewKey else { return }
            plan = Plan(key: key, samples: rows)
            variant = rows.first?["code"]?.string
        } catch where !Task.isCancelled && key == previewKey { previewIssue = error.localizedDescription }
        catch {}
    }

    private func export() async {
        guard !busy, let plan = currentPlan, let api = studio.api else { return }
        busy = true
        defer { busy = false }
        issue = nil
        let selectedProfile = printProfile.choice
        let selectedMachine = standardMachine
        do {
            // Older hosts ignore expected_codes. Check that the reviewed samples still match before sharing.
            if studio.usesLegacyHost {
                let rows: [StudioFields] = try await api.write("surfaces/plan", method: "POST", body: plan.key.input)
                guard !Task.isCancelled, plan.key == previewKey else { return }
                if rows.compactMap({ $0["code"] }) != plan.codes {
                    throw StudioAPIError.http(409, "A selected filament changed. Refresh the preview before exporting.")
                }
            }
            var fields = plan.key.input
            fields["expected_codes"] = .array(plan.codes)
            if let selectedMachine {
                fields["standard_machine"] = .string(selectedMachine.rawValue)
            } else {
                try printProfile.writeFields(into: &fields, using: printProfiles)
            }
            let exported = try await studio.download("surfaces/plate", body: fields,
                                                     fallback: isSampler ? "surface-sampler.3mf" : "surface-plate.3mf")
            guard studio.connectionID == plan.key.connectionID, studio.studioID == plan.key.studioID,
                  !studio.opening else { return }
            file = exported
        } catch {
            guard studio.connectionID == plan.key.connectionID, studio.studioID == plan.key.studioID,
                  !studio.opening else { return }
            if printProfile.invalidate(after: error, submitted: selectedProfile) {
                await studio.refresh(force: true)
                issue = PhonePrintProfileSelection.reviewMessage
            } else if let failure = error as? StudioAPIError, case .http(409, let message) = failure,
                      message.localizedCaseInsensitiveContains("selected filament changed") {
                if self.plan?.key == plan.key { self.plan = nil }
                issue = "The selected filament changed. Review the refreshed preview before sharing."
                await studio.refreshAfterWrite(connectionID: plan.key.connectionID)
                if previewKey == plan.key { previewAttempt &+= 1 }
            } else {
                issue = error.localizedDescription
            }
        }
    }
}

private nonisolated struct PhoneSurfaceApplySelection {
    let profileID: Int
    let revision: Int
    let connectionID: UUID
    let studioID: String?
    let origin: URL

    init?(profile: StudioRecord, connectionID: UUID, studioID: String?, origin: URL?) {
        guard let profileID = profile.recordID, let revision = profile.version,
              !profile.flag("pending"), let origin else { return nil }
        self.profileID = profileID
        self.revision = revision
        self.connectionID = connectionID
        self.studioID = studioID
        self.origin = origin
    }

    func matches(connectionID: UUID, studioID: String?, origin: URL?) -> Bool {
        self.connectionID == connectionID && self.studioID == studioID && self.origin == origin
    }
}

private struct PhoneSurfaceApply: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let selection: PhoneSurfaceApplySelection
    @State private var importing = false
    @State private var source: URL?
    @State private var face = "top"
    @State private var width = 18.0
    @State private var height = 18.0
    @State private var across = 0.0
    @State private var up = 0.0
    @State private var file: URL?
    @State private var busy = false
    @State private var issue: String?

    private var isSelectedStudio: Bool {
        selection.matches(connectionID: studio.connectionID, studioID: studio.studioID, origin: studio.api?.origin)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Part") {
                    Button(source?.lastPathComponent ?? "Choose STL", systemImage: "doc") { importing = true }
                        .disabled(!isSelectedStudio || studio.opening || busy)
                    Picker("Flat face", selection: $face) {
                        ForEach(["top", "bottom", "front", "back", "left", "right"], id: \.self) { Text($0.capitalized).tag($0) }
                    }
                }
                Section("Texture placement") {
                    PhoneNumberField("Width", value: $width, unit: "mm")
                    PhoneNumberField("Height", value: $height, unit: "mm")
                    PhoneNumberField("Horizontal offset", value: $across, unit: "mm")
                    PhoneNumberField("Vertical offset", value: $up, unit: "mm")
                }
                Section {
                    Button("Share textured STL", systemImage: "square.and.arrow.up") { Task { await export() } }
                        .disabled(source == nil || !isSelectedStudio || !studio.online || studio.opening || busy)
                }
                if !isSelectedStudio {
                    Section { PhoneProblem(message: "The selected Studio changed. Open Apply to STL again before sharing.") }
                } else if let issue {
                    Section { PhoneProblem(message: issue) }
                }
            }
            .navigationTitle("Apply to STL")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "stl") ?? .data]) { result in
                guard isSelectedStudio, !studio.opening else { return }
                switch result {
                case .success(let url): source = url
                case .failure(let error): issue = error.localizedDescription
                }
            }
            .modifier(PhoneShare(url: $file))
        }
    }

    private func export() async {
        guard let source, isSelectedStudio, studio.online, !studio.opening, !busy else { return }
        var settings: StudioFields = [
            "id": .int(selection.profileID), "revision": .int(selection.revision), "face": .string(face),
            "width": .double(width), "height": .double(height),
            "offset_u": .double(across), "offset_v": .double(up),
        ]
        busy = true
        defer { busy = false }
        issue = nil
        do {
            let data = try await PhoneLocalFile.read(source)
            try Task.checkCancellation()
            guard isSelectedStudio, !studio.opening else { return }
            settings["stl_base64"] = .string(data.base64EncodedString())
            let exported = try await studio.download("surfaces/apply", body: settings, fallback: "surfaced-part.stl")
            guard isSelectedStudio, !studio.opening else { return }
            file = exported
        } catch where !Task.isCancelled && isSelectedStudio {
            issue = error.localizedDescription
        } catch {}
    }
}

private struct PhoneSurfaceObservation: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let code: String
    @State private var notes = ""
    @State private var favorite = false
    @State private var photo: PhotosPickerItem?
    @State private var saving = false
    @State private var issue: String?
    @State private var attempt = StudioObservationAttempt()
    @State private var requiresHistoryReview = false

    var body: some View {
        NavigationStack {
            Form {
                TextField("Print notes", text: $notes, axis: .vertical).lineLimit(3...7)
                let photoTitle = photo == nil ? "Attach a photo" : "Photo selected"
                PhotosPicker(selection: $photo, matching: .images) {
                    Label(photoTitle, systemImage: "photo")
                }
                if photo != nil { Button("Remove photo", role: .destructive) { photo = nil } }
                Toggle("Favorite result", isOn: $favorite)
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle("Printed Sample")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || !studio.online || requiresHistoryReview ||
                                  (notes.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !favorite && photo == nil))
                }
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private func save() async {
        guard !saving, !requiresHistoryReview, studio.online, !studio.opening else { return }
        let connection = studio.connectionID
        let scope = studio.studioID ?? studio.selectedAddress
        saving = true
        defer { saving = false }
        do {
            var body: StudioFields = ["notes": .string(notes), "favorite": .bool(favorite)]
            if let photo {
                guard let bytes = try await photo.loadTransferable(type: Data.self),
                      let converted = await Self.jpeg(bytes) else {
                    throw StudioAPIError.http(400, "Couldn’t prepare this photo. Pick another image.")
                }
                body["photo"] = .string("data:image/jpeg;base64," + converted.base64EncodedString())
            }
            let operation = attempt.operation(for: body, studio: scope)
            try await studio.logSurfaceResult(for: code, fields: body, operation: operation, connectionID: connection)
            dismiss()
        } catch {
            if case StudioObservationIssue.unconfirmed(false) = error { requiresHistoryReview = true }
            issue = error.localizedDescription
        }
    }

    @concurrent private nonisolated static func jpeg(_ input: Data) async -> Data? {
        guard let source = CGImageSourceCreateWithData(input as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 1_200,
              ] as CFDictionary) else { return nil }
        for quality in [0.82, 0.65, 0.48] {
            let output = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            if CGImageDestinationFinalize(destination), output.length <= 900_000 { return Data(referencing: output) }
        }
        return nil
    }
}
