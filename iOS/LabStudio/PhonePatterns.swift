import SwiftUI

private nonisolated struct PhonePatternRecipe: Equatable, Sendable {
    enum Shape: String, CaseIterable, Identifiable {
        case tile, cube, cylinder, sphere, spindle

        var id: Self { self }
        var title: String { self == .spindle ? "Waisted drum" : rawValue.capitalized }
        var round: Bool { self != .tile && self != .cube }
        var measuring: (width: Double, depth: Double, height: Double) {
            switch self {
            case .tile: (42, 4, 16)
            case .cube: (28, 28, 28)
            case .cylinder: (20, 20, 52)
            case .sphere: (32, 32, 30)
            case .spindle: (32, 32, 36)
            }
        }
    }

    enum Brush: String, CaseIterable, Identifiable {
        case cell = "Cell"
        case row = "Full row"
        case column = "Full column"
        case fill = "Fill region"
        case alternate = "Alternate layers"
        var id: Self { self }
    }

    static let layers = [0.12, 0.16, 0.20, 0.24, 0.28]
    static let fallbackColor = "#A3A3A3"
    var fields: StudioFields

    var name: String { fields["name"]?.string ?? "Pattern" }
    var shape: Shape { Shape(rawValue: fields["shape"]?.string ?? "") ?? .spindle }
    var layer: Double { fields["layer"]?.number ?? 0.2 }
    var repeats: Int { fields["repeats"]?.int ?? 4 }
    var stretch: Int { fields["stretch"]?.int ?? 1 }
    var phase: Int { fields["phase"]?.int ?? 0 }
    var rows: [[Int]] { fields["rows"]?.array?.map { $0.array?.compactMap(\.int) ?? [] } ?? [] }
    var palette: [Int?] { fields["palette"]?.array?.map(\.int) ?? [] }
    var inks: [StudioFields] { fields["inks"]?.array?.compactMap(\.object) ?? [] }
    var width: Double { fields["sample_width_mm"]?.number ?? shape.measuring.width }
    var depth: Double { fields["sample_depth_mm"]?.number ?? shape.measuring.depth }
    var diameter: Double { fields["sample_diameter_mm"]?.number ?? shape.measuring.width }
    var height: Double {
        if let layers = fields["sample_layers"]?.int { return Double(layers) * layer }
        return fields["sample_height_mm"]?.number ?? shape.measuring.height
    }

    var valid: Bool {
        let rows = rows
        let count = max(palette.count, inks.count)
        guard let width = rows.first?.count, (1...8).contains(width), (1...192).contains(rows.count),
              (1...8).contains(count), (1...12).contains(repeats), (1...8).contains(stretch),
              rows.indices.contains(phase), Self.layers.contains(layer) else { return false }
        return rows.allSatisfy { $0.count == width && $0.allSatisfy { (0..<count).contains($0) } }
    }

    func printable(among filaments: Set<Int>) -> Bool {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let ids = palette.compactMap { $0 }
        return valid && (1...80).contains(name.unicodeScalars.count) &&
            ids.count == max(palette.count, inks.count) &&
            Set(ids).count == ids.count && ids.allSatisfy(filaments.contains) &&
            (layer...200).contains(height)
    }

    var templateFields: StudioFields {
        var result: StudioFields = ["shape": .string(shape.rawValue), "columns": .int(rows.first?.count ?? 1),
                                    "repeats": .int(repeats), "sample_height_mm": .double(height)]
        for name in ["sample_width_mm", "sample_depth_mm", "sample_diameter_mm"] { result[name] = fields[name] }
        return result
    }

    func color(_ index: Int, byID colors: [Int: String], preferTemplate: Bool = false) -> String {
        let template = inks.indices.contains(index) ? inks[index]["color"]?.string : nil
        if preferTemplate, let template { return template }
        let bound = palette.indices.contains(index) ? palette[index].flatMap { colors[$0] } : nil
        return bound ?? template ?? Self.fallbackColor
    }

    static func starter(using filament: Int) -> Self {
        Self(fields: ["name": .string("Untitled pattern"), "shape": .string("spindle"),
                      "layer": .double(0.2), "repeats": .int(4), "stretch": .int(1), "phase": .int(0),
                      "palette": .array([.int(filament)]),
                      "rows": .array(Array(repeating: .array(Array(repeating: .int(0), count: 4)), count: 16))])
    }

    static func collection(_ study: StudioFields, filaments: [StudioRecord]) -> Self {
        var result = Self(fields: study)
        let inks = result.inks
        let families = Dictionary(grouping: filaments) { record in
            record.text("material").uppercased().split(whereSeparator: { " +_-".contains($0) }).first.map(String.init) ?? ""
        }
        var assignments = [Int?](repeating: nil, count: inks.count)
        var bestCount = 0
        var bestDistance = Double.infinity
        // Bind distinct colors within one material family. Unbound inks retain
        // their study colors and can be assigned explicitly before printing.
        for family in families.keys.sorted() {
            let candidates = families[family] ?? []
            let matches = inks.enumerated().flatMap { index, ink in
                candidates.compactMap { record -> (Int, Int, Double)? in
                    guard let id = record.recordID else { return nil }
                    return (index, id, distance(ink["color"]?.string ?? fallbackColor, record.text("color")))
                }
            }.sorted {
                if $0.2 != $1.2 { return $0.2 < $1.2 }
                if $0.0 != $1.0 { return $0.0 < $1.0 }
                return $0.1 < $1.1
            }
            var trial = [Int?](repeating: nil, count: inks.count)
            var taken = Set<Int>()
            var distance = 0.0
            for (slot, id, score) in matches where trial[slot] == nil && taken.insert(id).inserted {
                trial[slot] = id
                distance += score
            }
            if taken.count > bestCount || (taken.count == bestCount && distance < bestDistance) {
                assignments = trial
                bestCount = taken.count
                bestDistance = distance
            }
        }
        result.setPalette(assignments)
        return result
    }

    private static func distance(_ target: String, _ candidate: String) -> Double {
        func components(_ hex: String) -> (Double, Double, Double, Double) {
            let rgb = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0xA3A3A3
            let r = Double(rgb >> 16 & 255)
            let g = Double(rgb >> 8 & 255)
            let b = Double(rgb & 255)
            let x = r - (g + b) / 2
            let y = (g - b) * sqrt(3) / 2
            return ((r + g + b) / 3, x, y, hypot(x, y))
        }
        let (light, x, y, chroma) = components(target)
        let (otherLight, otherX, otherY, otherChroma) = components(candidate)
        let difference = pow(light - otherLight, 2) + 0.5 * pow(chroma - otherChroma, 2)
        if chroma <= 20 { return difference }
        if otherChroma <= 10 { return difference + 10_000 }
        return difference + 55_000 * (1 - (x * otherX + y * otherY) / (chroma * otherChroma))
    }

    mutating func setPalette(_ ids: [Int?]) {
        fields["palette"] = .array(ids.map { $0.map(StudioValue.int) ?? .null })
    }

    mutating func bind(_ id: Int, at index: Int) {
        var ids = palette
        guard ids.indices.contains(index) else { return }
        if let previous = ids.firstIndex(of: id), previous != index { ids[previous] = ids[index] }
        ids[index] = id
        setPalette(ids)
    }

    mutating func removeInk(_ index: Int) {
        var ids = palette
        guard ids.count > 1, ids.indices.contains(index) else { return }
        ids.remove(at: index)
        setPalette(ids)
        if var colors = fields["inks"]?.array, colors.indices.contains(index) {
            colors.remove(at: index)
            fields["inks"] = .array(colors)
        }
        setRows(rows.map { $0.map { $0 == index ? 0 : $0 > index ? $0 - 1 : $0 } })
    }

    mutating func setShape(_ next: Shape) {
        guard shape != next else { return }
        if shape.round != next.round {
            if next.round {
                fields["sample_diameter_mm"] = fields["sample_width_mm"] ?? fields["sample_depth_mm"]
                fields["sample_width_mm"] = nil
                fields["sample_depth_mm"] = nil
            } else {
                fields["sample_width_mm"] = fields["sample_diameter_mm"]
                fields["sample_depth_mm"] = fields["sample_diameter_mm"]
                fields["sample_diameter_mm"] = nil
            }
        }
        fields["shape"] = .string(next.rawValue)
    }

    mutating func resize(courses: Int, columns: Int) {
        let source = rows
        guard (1...192).contains(courses), (1...8).contains(columns),
              let width = source.first?.count, !source.isEmpty, width > 0 else { return }
        setRows((0..<courses).map { row in
            (0..<columns).map { column in source[row % source.count][column % width] }
        })
        fields["phase"] = .int(min(phase, courses - 1))
    }

    mutating func paint(row: Int, column: Int, ink: Int, brush: Brush) {
        var edited = rows
        guard edited.indices.contains(row), edited[row].indices.contains(column), palette.indices.contains(ink) else { return }
        switch brush {
        case .cell: edited[row][column] = ink
        case .row: edited[row] = edited[row].map { _ in ink }
        case .column:
            for line in edited.indices { edited[line][column] = ink }
        case .alternate:
            for line in edited.indices where line % 2 == row % 2 { edited[line][column] = ink }
        case .fill:
            let target = edited[row][column]
            guard target != ink else { return }
            let columns = edited[row].count
            var stack = [row * columns + column]
            while let cell = stack.popLast() {
                let row = cell / columns, column = cell % columns
                guard edited[row][column] == target else { continue }
                edited[row][column] = ink
                if row > 0 { stack.append(cell - columns) }
                if row + 1 < edited.count { stack.append(cell + columns) }
                if column > 0 { stack.append(cell - 1) }
                if column + 1 < columns { stack.append(cell + 1) }
            }
        }
        setRows(edited)
    }

    private mutating func setRows(_ rows: [[Int]]) {
        fields["rows"] = .array(rows.map { .array($0.map(StudioValue.int)) })
    }
}

struct PhonePatterns: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var content: Catalog?
    @State private var loadedConnection: UUID?
    @State private var issue: String?
    @State private var retry = 0
    @State private var query = ""
    @State private var presentingNew = false

    private struct Catalog {
        let saved: [StudioRecord]
        let collection: [StudioFields]
        let layered: [StudioRecord]
    }

    private struct Request: Equatable {
        let connection: UUID
        let online: Bool
        let retry: Int
    }

    private var scope: Request { Request(connection: studio.connectionID, online: studio.online && !studio.opening, retry: retry) }
    private var filaments: [StudioRecord] { PhonePatternLibrary.filaments(studio) }
    private var colors: [Int: String] { PhonePatternLibrary.colors(filaments) }

    var body: some View {
        Group {
            if loadedConnection == scope.connection, let content {
                list(content)
            } else if !scope.online {
                ContentUnavailableView("Patterns are offline", systemImage: "wifi.slash",
                                       description: Text("Connect to your Studio to open its patterns."))
            } else if let issue {
                ContentUnavailableView {
                    Label("Patterns unavailable", systemImage: "square.grid.3x3")
                } description: {
                    Text(issue)
                } actions: {
                    Button("Try Again") { retry += 1 }
                }
            } else {
                ProgressView("Opening Patterns").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .navigationTitle("Patterns")
        .background(PhoneColor.paper.ignoresSafeArea())
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("New pattern", systemImage: "plus") { presentingNew = true }.labelStyle(.iconOnly)
                    .disabled(!scope.online || filaments.isEmpty)
            }
        }
        .navigationDestination(isPresented: $presentingNew) {
            if let id = filaments.first?.recordID {
                PhonePatternEditor(recipe: .starter(using: id), source: scope.connection) { retry += 1 }
            }
        }
        .task(id: scope) { [scope] in await load(scope) }
    }

    private func list(_ catalog: Catalog) -> some View {
        let saved = catalog.saved.filter { matches($0.title) }
        let collection = catalog.collection.filter { matches($0["name"]?.string ?? "") }
        let layered = catalog.layered.filter { matches($0.title) }
        return List {
            if !scope.online { PhoneTag(title: "Offline", icon: "wifi.slash") }
            if let issue { PhoneProblem(message: issue) }
            if filaments.isEmpty {
                Text("Add a library filament to save, print, or edit a pattern in Design.").foregroundStyle(.secondary)
            }
            if !saved.isEmpty {
                Section("Saved patterns") {
                    ForEach(saved) { record in
                        let recipe = PhonePatternRecipe(fields: record.fields)
                        if recipe.valid {
                            NavigationLink {
                                PhonePatternEditor(recipe: recipe, source: scope.connection,
                                                   id: record.recordID, revision: record.version) { retry += 1 }
                            } label: { row(recipe, detail: "\(recipe.shape.title) · \(recipe.rows.count) courses") }
                        }
                    }
                }
            }
            if !collection.isEmpty {
                Section("Pattern collection") {
                    ForEach(collection.indices, id: \.self) { index in
                        let recipe = PhonePatternRecipe.collection(collection[index], filaments: filaments)
                        if recipe.valid {
                            NavigationLink {
                                PhonePatternEditor(recipe: recipe, source: scope.connection) { retry += 1 }
                            } label: { row(recipe, detail: "\(recipe.shape.title) · \(recipe.inks.count) inks", reference: true) }
                        }
                    }
                }
            }
            if !layered.isEmpty {
                Section("Layered surfaces") {
                    ForEach(layered) { surface in
                        if let fields = PhoneDesignPatternSelection.layeredCheck(surface, filaments: filaments) {
                            let recipe = PhonePatternRecipe(fields: fields)
                            NavigationLink {
                                PhonePatternEditor(recipe: recipe, source: scope.connection) { retry += 1 }
                            } label: { row(recipe, detail: "Layered Check · Surface library") }
                        } else {
                            Label(surface.title, systemImage: "square.3.layers.3d").foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if saved.isEmpty && collection.isEmpty && layered.isEmpty {
                ContentUnavailableView.search(text: query)
            }
        }
        .searchable(text: $query, prompt: "Search patterns")
        .scrollContentBackground(.hidden)
        .refreshable { retry += 1 }
    }

    private func matches(_ name: String) -> Bool {
        let cleaned = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned.isEmpty || name.localizedStandardContains(cleaned)
    }

    private func row(_ recipe: PhonePatternRecipe, detail: String, reference: Bool = false) -> some View {
        HStack(spacing: 13) {
            PhonePatternSwatch(recipe: recipe, colors: colors, prefersTemplate: reference)
                .frame(width: 71, height: 58)
                .clipShape(RoundedRectangle(cornerRadius: 7))
                .overlay { RoundedRectangle(cornerRadius: 7).strokeBorder(.primary.opacity(0.14)) }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(recipe.name).font(.headline).foregroundStyle(.primary)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
            .padding(.vertical, 4)
        }
    }

    private func load(_ request: Request) async {
        guard request.online, let api = studio.api else { return }
        issue = nil
        do {
            async let saved: [StudioRecord] = api.read("surfaces/patterns")
            async let collection: [StudioFields] = api.read("surfaces/patterns/collection")
            async let surfaces: [StudioRecord] = api.read("surfaces/profiles")
            let result = try await (saved, collection, surfaces)
            guard self.scope == request, !Task.isCancelled else { return }
            content = Catalog(saved: result.0, collection: result.1, layered: result.2.filter { $0.text("kind") == "layered_check" })
            loadedConnection = request.connection
        } catch {
            guard self.scope == request, !Task.isCancelled else { return }
            issue = (error as? StudioAPIError)?.status == 404
                ? "Update your Studio host to open Patterns."
                : error.localizedDescription
        }
    }
}

private enum PhonePatternLibrary {
    static func filaments(_ studio: PhoneStudio) -> [StudioRecord] {
        studio.records("filaments").filter { ($0.recordID ?? 0) > 0 && !$0.flag("pending") }
            .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    }

    static func colors(_ filaments: [StudioRecord]) -> [Int: String] {
        Dictionary(filaments.compactMap { item in item.recordID.map { ($0, item.text("color")) } },
                   uniquingKeysWith: { first, _ in first })
    }
}

private struct PhonePatternSwatch: View {
    let recipe: PhonePatternRecipe
    let colors: [Int: String]
    var prefersTemplate = false

    var body: some View {
        let grid = recipe.rows
        let palette = (0..<max(recipe.palette.count, recipe.inks.count)).map {
            PhoneColor.filament(recipe.color($0, byID: colors, preferTemplate: prefersTemplate))
        }
        Canvas { context, size in
            guard let width = grid.first?.count, width > 0, !grid.isEmpty, !palette.isEmpty else { return }
            let columns = width * min(recipe.repeats, 3)
            let courses = min(grid.count, 72)
            let cellWidth = size.width / CGFloat(columns)
            let cellHeight = size.height / CGFloat(courses)
            for line in 0..<courses {
                let actual = (grid.count - 1 - (line * grid.count / courses) + recipe.phase) % grid.count
                for column in 0..<columns {
                    let index = grid[actual][column % width]
                    guard palette.indices.contains(index) else { continue }
                    let rect = CGRect(x: CGFloat(column) * cellWidth, y: CGFloat(line) * cellHeight,
                                      width: cellWidth + 0.5, height: cellHeight + 0.5)
                    context.fill(Path(rect), with: .color(palette[index]))
                }
            }
        }
    }
}

private struct PhonePatternEditor: View {
    @Environment(PhoneStudio.self) private var studio
    let source: UUID
    let didSave: () -> Void

    @State private var draft: PhonePatternRecipe
    @State private var baseline: PhonePatternRecipe?
    @State private var savedID: Int?
    @State private var revision: Int?
    @State private var undo: [PhonePatternRecipe] = []
    @State private var redo: [PhonePatternRecipe] = []
    @State private var activeInk = 0
    @State private var brush = PhonePatternRecipe.Brush.cell
    @State private var section = Section.repeatGrid
    @State private var busy = false
    @State private var issue: String?
    @State private var exporting = false
    @State private var askingCopy = false
    @State private var copyName = ""
    @State private var workingKey = "study-local-" + UUID().uuidString.lowercased()

    private enum Section: String, CaseIterable, Identifiable {
        case repeatGrid = "Repeat"
        case sample = "Print sample"
        var id: Self { self }
    }

    init(recipe: PhonePatternRecipe, source: UUID, id: Int? = nil, revision: Int? = nil, didSave: @escaping () -> Void) {
        self.source = source
        self.didSave = didSave
        _draft = State(initialValue: recipe)
        _baseline = State(initialValue: id == nil ? nil : recipe)
        _savedID = State(initialValue: id)
        _revision = State(initialValue: revision)
    }

    private var online: Bool { studio.connectionID == source && studio.online && !studio.opening }
    private var filaments: [StudioRecord] { PhonePatternLibrary.filaments(studio) }
    private var colors: [Int: String] { PhonePatternLibrary.colors(filaments) }
    private var printable: Bool { draft.printable(among: Set(colors.keys)) }
    private var exactRevision: String? {
        guard draft == baseline, let savedID, let revision else { return nil }
        return "\(savedID)@\(revision)"
    }

    var body: some View {
        Group {
            if studio.connectionID != source {
                ContentUnavailableView("Studio changed", systemImage: "externaldrive.badge.exclamationmark",
                                       description: Text("Open a pattern from the current Studio."))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if !online { PhoneTag(title: "Offline", icon: "wifi.slash") }
                        if let issue { PhoneProblem(message: issue) }
                        TextField("Pattern name", text: Binding(get: { draft.name }, set: { value in
                            change { $0.fields["name"] = .string(value) }
                        }))
                        .font(.headline)
                        .textFieldStyle(.roundedBorder)
                        Picker("Pattern editor", selection: $section) {
                            ForEach(Section.allCases) { Text($0.rawValue).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        if section == .repeatGrid { repeatEditor } else { sampleEditor }
                        actions
                        if !printable {
                            Text("Assign a library filament to every ink and give the pattern a name before saving or printing.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .padding(18)
                }
                .scrollDismissesKeyboard(.interactively)
                .background(PhoneColor.paper.ignoresSafeArea())
            }
        }
        .navigationTitle(draft.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("Undo", systemImage: "arrow.uturn.backward") { step(backward: true) }.disabled(undo.isEmpty || busy)
                    Button("Redo", systemImage: "arrow.uturn.forward") { step(backward: false) }.disabled(redo.isEmpty || busy)
                    Button("Save", systemImage: "tray.and.arrow.down") { save() }
                        .disabled(!online || !printable || busy || draft == baseline)
                    Button("Save a Copy…", systemImage: "plus.square.on.square") {
                        copyName = draft.name + " copy"
                        askingCopy = true
                    }
                    .disabled(!online || !printable || busy)
                } label: { Label("Pattern Actions", systemImage: "ellipsis.circle") }
            }
        }
        .alert("Save a copy", isPresented: $askingCopy) {
            TextField("Pattern name", text: $copyName)
            Button("Cancel", role: .cancel) {}
            Button("Save") { save(copy: copyName) }
        }
        .sheet(isPresented: $exporting) {
            PhonePatternExport(recipe: draft, source: source)
        }
    }

    private var repeatEditor: some View {
        VStack(alignment: .leading, spacing: 13) {
            inkControls
            Picker("Brush", selection: $brush) {
                ForEach(PhonePatternRecipe.Brush.allCases) { Text($0.rawValue).tag($0) }
            }
            HStack {
                Text("Repeat grid").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Text("\(draft.rows.first?.count ?? 0) columns · \(draft.rows.count) courses")
                    .font(.caption).foregroundStyle(.secondary)
            }
            grid
            Stepper("Columns: \(draft.rows.first?.count ?? 1)", value: Binding(
                get: { draft.rows.first?.count ?? 1 },
                set: { next in change { $0.resize(courses: $0.rows.count, columns: next) } }
            ), in: 1...8)
            Stepper("Courses: \(draft.rows.count)", value: Binding(
                get: { draft.rows.count },
                set: { next in change { $0.resize(courses: next, columns: $0.rows.first?.count ?? 1) } }
            ), in: 1...192)
        }
        .padding(13)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 14))
    }

    private var inkControls: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView(.horizontal) {
                HStack(spacing: 7) {
                    ForEach(draft.palette.indices, id: \.self) { index in
                        Button { activeInk = index } label: {
                            HStack(spacing: 5) {
                                Circle().fill(PhoneColor.filament(draft.color(index, byID: colors)))
                                    .overlay { Circle().strokeBorder(.primary.opacity(0.18)) }
                                    .frame(width: 17, height: 17)
                                Text("\(index + 1)").monospacedDigit()
                            }
                            .padding(.horizontal, 8)
                            .frame(minWidth: 44, minHeight: 44)
                            .background(index == activeInk ? PhoneColor.selection : PhoneColor.paper, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Ink \(index + 1), \(inkName(index))")
                        .accessibilityAddTraits(index == activeInk ? .isSelected : [])
                    }
                }
            }
            if draft.palette.indices.contains(activeInk) {
                let selected = draft.palette[activeInk] ?? 0
                Picker("Ink \(activeInk + 1) filament", selection: Binding(get: { selected }, set: { id in
                    if id > 0 { change { $0.bind(id, at: activeInk) } }
                })) {
                    if selected == 0 { Text("Choose filament").tag(0) }
                    if selected > 0 && colors[selected] == nil { Text("Missing filament").tag(selected) }
                    ForEach(filaments) { item in
                        if let id = item.recordID { Text(item.title).tag(id) }
                    }
                }
            }
            HStack {
                Menu("Add Ink", systemImage: "plus") {
                    ForEach(filaments) { item in
                        if let id = item.recordID, !draft.palette.contains(id) {
                            Button(item.title) {
                                change { $0.setPalette($0.palette + [id]) }
                                activeInk = max(0, draft.palette.count - 1)
                            }
                        }
                    }
                }
                .disabled(draft.palette.count >= 8 || !filaments.contains { !draft.palette.contains($0.recordID) })
                Spacer()
                if draft.palette.count > 1 {
                    Button("Remove Ink", systemImage: "minus") { change { $0.removeInk(activeInk) } }
                }
            }
            .buttonStyle(.bordered)
        }
    }

    private var grid: some View {
        let rows = draft.rows
        let columns = rows.first?.count ?? 1
        return ScrollView(.horizontal) {
            ScrollView(.vertical) {
                LazyVStack(spacing: 0) {
                    ForEach(Array(rows.indices.reversed()), id: \.self) { row in
                        HStack(spacing: 0) {
                            ForEach(0..<columns, id: \.self) { column in
                                cell(row: row, column: column, ink: rows[row][column])
                            }
                        }
                    }
                }
            }
            .frame(height: min(CGFloat(rows.count * 44), 310))
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .border(.primary.opacity(0.15))
    }

    private func cell(row: Int, column: Int, ink: Int) -> some View {
        Button {
            change { $0.paint(row: row, column: column, ink: activeInk, brush: brush) }
        } label: {
            Rectangle().fill(PhoneColor.filament(draft.color(ink, byID: colors)))
                .overlay { Rectangle().strokeBorder(.black.opacity(0.22), lineWidth: 0.5) }
                .frame(width: 44, height: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Course \(row + 1), column \(column + 1)")
        .accessibilityValue(inkName(ink))
        .accessibilityHint("Apply \(brush.rawValue.lowercased()) using ink \(activeInk + 1)")
    }

    private func inkName(_ ink: Int) -> String {
        if draft.palette.indices.contains(ink), let id = draft.palette[ink],
           let item = filaments.first(where: { $0.recordID == id }) { return item.title }
        return draft.inks.indices.contains(ink) ? draft.inks[ink]["name"]?.string ?? "Unassigned" : "Unassigned"
    }

    private var sampleEditor: some View {
        VStack(alignment: .leading, spacing: 13) {
            PhonePatternPrintPreview(recipe: draft, colors: colors, source: source)
                .frame(height: 280)
                .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
            Picker("Sample form", selection: Binding(get: { draft.shape }, set: { next in change { $0.setShape(next) } })) {
                ForEach(PhonePatternRecipe.Shape.allCases) { Text($0.title).tag($0) }
            }
            Picker("Print layer height", selection: Binding(get: { draft.layer }, set: { next in
                if let count = draft.fields["sample_layers"]?.int, Double(count) * next > 200 {
                    issue = "Reduce the sample height before using this layer height."
                } else if draft.fields["sample_height_mm"]?.number.map({ $0 < next }) == true {
                    issue = "Increase the sample height before using this layer height."
                } else { change { $0.fields["layer"] = .double(next) } }
            })) {
                ForEach(PhonePatternRecipe.layers, id: \.self) { height in
                    Text(height.formatted(.number.precision(.fractionLength(2))) + " mm").tag(height)
                }
            }
            if draft.shape.round {
                dimension("Diameter", field: "sample_diameter_mm", current: draft.diameter, minimum: 3)
            } else {
                dimension("Width", field: "sample_width_mm", current: draft.width, minimum: 3)
                dimension("Depth", field: "sample_depth_mm", current: draft.depth, minimum: 3)
            }
            dimension("Height", field: "sample_height_mm", current: draft.height, minimum: draft.layer)
            stepper("Horizontal repeats", field: "repeats", value: draft.repeats, range: 1...12)
            stepper("Layers per course", field: "stretch", value: draft.stretch, range: 1...8)
            stepper("Starting course", field: "phase", value: draft.phase + 1, range: 1...max(1, draft.rows.count), offset: 1)
            LabeledContent("Repeat height", value: "\((Double(draft.rows.count) * draft.layer * Double(draft.stretch)).formatted(.number.precision(.fractionLength(0...2)))) mm")
        }
    }

    private func dimension(_ title: String, field: String, current: Double, minimum: Double) -> some View {
        LabeledContent(title) {
            TextField(title, value: Binding(get: { current }, set: { value in
                guard (minimum...200).contains(value) else {
                    issue = "\(title) must be between \(minimum.formatted()) and 200 mm."
                    return
                }
                change {
                    if field == "sample_height_mm" { $0.fields["sample_layers"] = nil }
                    $0.fields[field] = .double(value)
                }
            }), format: .number.precision(.fractionLength(0...2)))
            .keyboardType(.numbersAndPunctuation)
            .textFieldStyle(.roundedBorder)
            .multilineTextAlignment(.trailing)
            .monospacedDigit()
            .frame(width: 95)
            .accessibilityLabel(title + " in millimeters")
        }
    }

    private func stepper(_ title: String, field: String, value: Int, range: ClosedRange<Int>, offset: Int = 0) -> some View {
        Stepper("\(title): \(value)", value: Binding(get: { value }, set: { next in
            change { $0.fields[field] = .int(next - offset) }
        }), in: range)
    }

    private var actions: some View {
        VStack(alignment: .leading, spacing: 10) {
            NavigationLink {
                PhoneDesign(pattern: PhoneDesignPatternSelection(key: exactRevision ?? workingKey, fields: draft.fields, connection: source))
            } label: { Label("Open in Design", systemImage: "cube") }
                .disabled(!online || !printable || busy)
            Button("Export 3MF…", systemImage: "square.and.arrow.up") { exporting = true }
                .disabled(!online || !printable || busy)
            if busy { ProgressView("Saving pattern") }
        }
        .buttonStyle(.bordered)
    }

    private func change(_ change: (inout PhonePatternRecipe) -> Void) {
        var next = draft
        change(&next)
        guard next != draft else { return }
        undo.append(draft)
        if undo.count > 60 { undo.removeFirst() }
        redo = []
        draft = next
        activeInk = min(activeInk, max(0, draft.palette.count - 1))
        issue = nil
    }

    private func step(backward: Bool) {
        if backward, let previous = undo.popLast() {
            redo.append(draft)
            draft = previous
        } else if !backward, let next = redo.popLast() {
            undo.append(draft)
            draft = next
        }
        activeInk = min(activeInk, max(0, draft.palette.count - 1))
        issue = nil
    }

    private func save(copy: String? = nil) {
        guard online, !busy, let api = studio.api else { return }
        var submitted = draft
        if let copy { submitted.fields["name"] = .string(copy.trimmingCharacters(in: .whitespacesAndNewlines)) }
        guard submitted.printable(among: Set(colors.keys)) else {
            issue = "Use a name of up to 80 characters and bind all inks to library filaments."
            return
        }
        var fields = submitted.fields
        let path: String
        let method: String
        if copy == nil, let savedID, let revision {
            path = "surfaces/patterns/\(savedID)"
            method = "PUT"
            fields["revision"] = .int(revision)
        } else {
            path = "surfaces/patterns"
            method = "POST"
        }
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do {
                let result: StudioRecord = try await api.write(path, method: method, body: fields)
                guard studio.connectionID == source, !Task.isCancelled else { return }
                savedID = result.recordID
                revision = result.version
                baseline = submitted
                if copy != nil { draft = submitted }
                didSave()
                await studio.refreshAfterWrite(connectionID: source)
            } catch {
                if studio.connectionID == source, !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }
}

private struct PhonePatternExport: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let recipe: PhonePatternRecipe
    let source: UUID
    @State private var choice = Choice.geometry
    @State private var machines: [String] = []
    @State private var file: URL?
    @State private var working = false
    @State private var issue: String?

    private enum Choice: Hashable {
        case geometry
        case standard(String)
        case saved(PhonePrintProfileOption)
    }

    private var profiles: [PhonePrintProfileOption] { PhonePrintProfilePicker.options(in: studio) }
    private var online: Bool { studio.connectionID == source && studio.online && !studio.opening }

    var body: some View {
        NavigationStack {
            Form {
                Picker("Print profile", selection: $choice) {
                    Text("Geometry only").tag(Choice.geometry)
                    ForEach(machines, id: \.self) { Text("\($0) · Standard").tag(Choice.standard($0)) }
                    ForEach(profiles) { Text($0.title).tag(Choice.saved($0)) }
                    if case .saved(let stale) = choice, !profiles.contains(stale) {
                        Text("Profile changed · Choose again").tag(choice)
                    }
                }
                Button("Share 3MF", systemImage: "square.and.arrow.up") { export() }
                    .disabled(!online || working)
                if working { ProgressView("Preparing pattern plate") }
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle("Export 3MF")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $file))
            .task {
                guard online, let api = studio.api else { return }
                if let presets = try? await api.read("process-presets", as: StudioProcessPresets.self),
                   studio.connectionID == source, !Task.isCancelled, presets.projectExport == true {
                    machines = StudioProcessPresets.printerModels.filter { !presets.processes(for: $0).isEmpty }
                }
            }
        }
    }

    private func export() {
        guard online else { return }
        var fields = recipe.fields
        switch choice {
        case .geometry: break
        case .standard(let model): fields["standard_machine"] = .string(model)
        case .saved(let profile):
            guard profiles.contains(profile) else { issue = PhonePrintProfileSelection.reviewMessage; return }
            fields["print_profile_id"] = .int(profile.id)
            fields["print_profile_version"] = .int(profile.revision)
        }
        working = true
        issue = nil
        Task {
            defer { working = false }
            do {
                guard online else { return }
                let url = try await studio.download("surfaces/patterns/export", body: fields, fallback: "pattern.3mf")
                if studio.connectionID == source, !Task.isCancelled { file = url }
            } catch {
                if studio.connectionID == source, !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }
}

private struct PhonePatternPrintPreview: View {
    @Environment(PhoneStudio.self) private var studio
    let recipe: PhonePatternRecipe
    let colors: [Int: String]
    let source: UUID
    @State private var cachedForm: PhonePatternForm?
    @State private var cachedFields: StudioFields?
    @State private var mesh: Data?
    @State private var issue: String?

    private struct Request: Equatable {
        var template: StudioFields
        var rows: [[Int]]
        var layer: Double
        var stretch: Int
        var phase: Int
        var online: Bool
    }

    var body: some View {
        let request = Request(template: recipe.templateFields, rows: recipe.rows,
                              layer: recipe.layer, stretch: recipe.stretch, phase: recipe.phase,
                              online: studio.connectionID == source && studio.online && !studio.opening)
        Group {
            if let mesh {
                StudioDesignPreview(data: mesh, filamentColors: Dictionary(uniqueKeysWithValues:
                    (0..<max(recipe.palette.count, recipe.inks.count)).map { ($0, recipe.color($0, byID: colors)) }))
            } else if let issue {
                ContentUnavailableView("Sample preview unavailable", systemImage: "cube.transparent",
                                       description: Text(issue)).font(.caption)
            } else {
                ProgressView("Preparing sample preview")
            }
        }
        .task(id: request) {
            guard studio.connectionID == source else { mesh = nil; return }
            do {
                let form: PhonePatternForm
                if let cachedForm, cachedFields == request.template {
                    form = cachedForm
                } else {
                    guard request.online, let api = studio.api else {
                        issue = "Connect to this Studio to prepare the sample."
                        return
                    }
                    form = try await api.write("surfaces/patterns/form", method: "POST", body: request.template)
                    guard studio.connectionID == source, !Task.isCancelled else { return }
                    cachedForm = form
                    cachedFields = request.template
                }
                let preview = await form.mesh(recipe)
                guard studio.connectionID == source, !Task.isCancelled else { return }
                mesh = preview
                issue = preview == nil ? "This sample can still be exported as 3MF." : nil
            } catch {
                guard studio.connectionID == source, !Task.isCancelled else { return }
                mesh = nil
                issue = error.localizedDescription
            }
        }
    }
}

private nonisolated struct PhonePatternForm: Decodable, Sendable {
    let dimensions: [Double]
    let points: [[Double]]
    let columns: [Int]
    let rings: [[Double]]

    private struct Header: Encodable {
        let vertices: Int
        let groups: [Group]
        struct Group: Encodable {
            let region = 0
            let filament: Int
            let offset: Int
            let count: Int
        }
    }

    @concurrent func mesh(_ recipe: PhonePatternRecipe) async -> Data? {
        let rows = recipe.rows
        let edgeCount = points.count
        guard recipe.valid, dimensions.count == 3,
              dimensions.allSatisfy({ $0.isFinite && $0 > 0 && $0 <= 200 }),
              (3...512).contains(edgeCount), columns.count == edgeCount,
              columns.allSatisfy({ rows[0].indices.contains($0) }),
              points.allSatisfy({ $0.count == 2 && $0.allSatisfy { abs($0) <= 200 } }),
              (2...512).contains(rings.count),
              rings.allSatisfy({ $0.count == 2 && $0[0].isFinite && (0...2).contains($0[1]) }) else { return nil }
        let width = dimensions[0], depth = dimensions[1], height = dimensions[2]
        guard abs(rings[0][0]) < 1e-6, abs(rings[rings.count - 1][0] - height) < 1e-6,
              zip(rings, rings.dropFirst()).allSatisfy({ $0[0] < $1[0] }) else { return nil }
        let step = recipe.layer * Double(recipe.stretch)
        func rowAt(_ course: Int) -> [Int] { rows[(recipe.phase + course) % rows.count] }
        var levels = Set(rings.map { $0[0] })
        for course in 1...max(1, Int(ceil(height / step))) {
            let level = Double(course) * step
            if level < height - 1e-8 && rowAt(course) != rowAt(course - 1) {
                levels.insert((level * 1e6).rounded() / 1e6)
            }
        }
        let heights = levels.sorted()
        let stride = recipe.shape.round ? 1 : 2
        guard heights.count * edgeCount * stride + edgeCount * 4 + 2 <= 1_200_000,
              (heights.count - 1) * edgeCount * 6 + edgeCount * 18 <= 4_000_000 else { return nil }
        var vertices: [UInt32] = []
        var groups = [[UInt32]](repeating: [], count: max(recipe.palette.count, recipe.inks.count))
        func vertex(_ x: Double, _ y: Double, _ z: Double, _ nx: Double, _ ny: Double, _ nz: Double) -> UInt32 {
            let index = UInt32(vertices.count / 6)
            for coordinate in [x, y, z - height / 2, nx, ny, nz] {
                vertices.append(Float(coordinate).bitPattern.littleEndian)
            }
            return index
        }
        var profile = 0
        var previous: UInt32 = 0
        for (level, z) in heights.enumerated() {
            if Task.isCancelled { return nil }
            while profile + 2 < rings.count && rings[profile + 1][0] < z { profile += 1 }
            let left = rings[profile], right = rings[profile + 1]
            let scale = left[1] + (right[1] - left[1]) * (z - left[0]) / (right[0] - left[0])
            let start = UInt32(vertices.count / 6)
            let row = level == 0 ? rowAt(0) : rowAt(Int((heights[level - 1] + z) / (2 * step)))
            for index in points.indices {
                let next = (index + 1) % edgeCount
                let x = points[index][0], y = points[index][1]
                let ex = points[next][0], ey = points[next][1]
                if recipe.shape.round {
                    let axialSlope: Double
                    switch recipe.shape {
                    case .sphere: axialSlope = (30 * z / height - 14) / 16 * (width / 32) / (height / 30)
                    case .spindle: axialSlope = (.pi / 6) * (width / 32) / (height / 36) * sin(2 * z * .pi / height)
                    default: axialSlope = 0
                    }
                    let radial = recipe.shape == .sphere ? scale : 1
                    _ = vertex(x * scale, y * scale, z, 2 * x / width * radial, 2 * y / depth * radial, axialSlope)
                } else {
                    let length = hypot(ex - x, ey - y)
                    guard length > 1e-8 else { return nil }
                    let nx = (ey - y) / length, ny = (x - ex) / length
                    _ = vertex(x * scale, y * scale, z, nx, ny, 0)
                    _ = vertex(ex * scale, ey * scale, z, nx, ny, 0)
                }
                if level > 0 {
                    let a = UInt32(index * stride)
                    let b = stride == 1 ? UInt32(next) : a + 1
                    groups[row[columns[index]]].append(contentsOf:
                        [previous + a, previous + b, start + b, previous + a, start + b, start + a])
                }
            }
            previous = start
            // End caps use the same colored perimeter and solid center as the exported plate.
            if (level == 0 || level == heights.count - 1), scale > 1e-8 {
                let top = level > 0
                let nz = top ? 1.0 : -1.0
                let capRow = rowAt(top ? max(0, Int(ceil((height / step * 1e8).rounded() / 1e8)) - 1) : 0)
                let center = vertex(0, 0, z, 0, 0, nz)
                let start = center + 1
                for point in points {
                    let x = point[0] * scale, y = point[1] * scale
                    _ = vertex(x, y, z, 0, 0, nz)
                    _ = vertex(x * (width - 2.4) / width, y * (depth - 2.4) / depth, z, 0, 0, nz)
                }
                for index in points.indices {
                    let a = start + UInt32(2 * index), b = a + 1
                    let c = start + UInt32(2 * ((index + 1) % edgeCount)), d = c + 1
                    groups[capRow[columns[index]]].append(contentsOf: top ? [a, c, d, a, d, b] : [a, d, c, a, b, d])
                    groups[capRow[0]].append(contentsOf: top ? [center, b, d] : [center, d, b])
                }
            }
        }
        var offset = 0
        var metadata: [Header.Group] = []
        for (ink, indices) in groups.enumerated() where !indices.isEmpty {
            metadata.append(Header.Group(filament: ink, offset: offset, count: indices.count))
            offset += indices.count
        }
        guard var header = try? JSONEncoder().encode(Header(vertices: vertices.count / 6, groups: metadata)) else { return nil }
        while !header.count.isMultiple(of: 4) { header.append(0x20) }
        var length = UInt32(header.count).littleEndian
        var data = withUnsafeBytes(of: &length) { Data($0) }
        data.append(header)
        vertices.withUnsafeBytes { data.append(contentsOf: $0) }
        for group in groups {
            group.map(\.littleEndian).withUnsafeBytes { data.append(contentsOf: $0) }
        }
        return data
    }
}
