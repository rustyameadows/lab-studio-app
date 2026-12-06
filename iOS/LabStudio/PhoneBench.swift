import SwiftUI
import UniformTypeIdentifiers

struct PhoneBench: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var queue = Queue.waiting
    @State private var selected: String?
    @State private var viewingBack = false
    @State private var tool: Tool?
    @State private var profile = PhonePrintProfileSelection()
    @State private var showImporter = false
    @State private var file: URL?
    @State private var busy = false
    @State private var issue: String?

    private enum Queue: String, CaseIterable {
        case waiting = "To print"
        case printed = "Printed"
    }

    private enum Tool: String, Identifiable {
        case style = "Swatch style"
        case stand = "Stand maker"
        case comparison = "Print comparison"
        var id: String { rawValue }
    }

    private var spools: [StudioRecord] { studio.records("filaments") }
    private var visible: [StudioRecord] { spools.filter { $0.flag("swatched") == (queue == .printed) } }
    private var spool: StudioRecord? { visible.first(where: { $0.id == selected }) ?? visible.first }
    private var profiles: [PhonePrintProfileOption] { PhonePrintProfilePicker.options(in: studio) }
    private var recipe: StudioFields {
        var body: StudioFields = ["filament_id": .int(spool?.recordID ?? 0)]
        body["house_version"] = studio.swatchStyle["version"]
        return body
    }
    private var colors: [String] {
        let base = spool?.text("color", fallback: "#aba49a") ?? "#aba49a"
        let accent = studio.swatchStyle["text_filament"]?.int.flatMap { id in
            spools.first(where: { $0.recordID == id })?.text("color", fallback: base)
        }
        return accent.map { [base, $0] } ?? [base]
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(spool?.title ?? "Sample swatch").font(.title2.weight(.semibold))
                        let shape = studio.swatchStyle["style"]?.string ?? "medallion"
                        Text(studio.records("custom-swatches").first(where: { $0.id == shape })?.title
                            ?? shape.capitalized).foregroundStyle(.secondary)
                    }
                    PhoneMeshStage(resource: "previews/swatch", bodyFields: recipe,
                                   subject: spool?.id ?? "sample", color: colors[0], colors: colors,
                                   camera: viewingBack ? .bottom : .orbit)
                        .frame(height: 260)
                        .overlay(alignment: .topLeading) {
                            Button(viewingBack ? "View front" : "View back", systemImage: "arrow.triangle.2.circlepath") {
                                viewingBack.toggle()
                            }
                            .buttonStyle(.bordered).padding(10)
                        }
                }

                exportActions
                queueContent
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
        }
        .navigationTitle("Swatch Bench")
        .onChange(of: studio.requestedBenchSpool, initial: true) {
            guard let request = studio.requestedBenchSpool, let row = spools.first(where: { $0.id == request }) else { return }
            queue = row.flag("swatched") ? .printed : .waiting
            selected = request
            studio.requestedBenchSpool = nil
        }
        .refreshable { await studio.refresh(force: true) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button(Tool.style.rawValue, systemImage: "slider.horizontal.3") { tool = .style }
                    Button(Tool.stand.rawValue, systemImage: "rectangle.split.3x1") { tool = .stand }
                    Button(Tool.comparison.rawValue, systemImage: "square.grid.2x2") { tool = .comparison }
                    Button("Import custom shape", systemImage: "square.and.arrow.down") { showImporter = true }
                } label: {
                    Label("Bench tools", systemImage: "ellipsis.circle")
                }
                .disabled(!studio.online || busy)
            }
        }
        .sheet(item: $tool) { next in
            if next == .style {
                PhoneSwatchStyle(filament: spool)
            } else {
                PhoneBenchBuilder(stand: next == .stand, filament: spool)
            }
        }
        .modifier(PhoneShare(url: $file))
        .fileImporter(isPresented: $showImporter,
                      allowedContentTypes: [UTType(filenameExtension: "stl") ?? .data, .json],
                      allowsMultipleSelection: true) { result in
            run {
                let fields = try await PhoneSwatchImport.read(result.get())
                guard let api = studio.api else { throw StudioAPIError.retry }
                let _: StudioRecord = try await api.write("custom-swatches", method: "POST", body: fields)
                await studio.refresh(force: true)
                tool = .style
            }
        }
        .alert("Swatch Bench", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("OK", role: .cancel) { issue = nil }
        } message: { Text(issue ?? "") }
    }

    private var exportActions: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !profiles.isEmpty || profile.choice != nil {
                PhonePrintProfilePicker(selection: $profile, profiles: profiles)
            }
            ViewThatFits(in: .horizontal) {
                HStack { exportButtons }
                VStack(alignment: .leading, spacing: 10) { exportButtons }
            }
        }
        .disabled(!studio.online || busy)
    }

    @ViewBuilder private var exportButtons: some View {
        Button("Share swatch", systemImage: "square.and.arrow.up") {
            run { try await export("swatch", fallback: "swatch.stl") }
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(profile.needsReview(using: profiles))
        Menu {
            Button("Share print queue") { run { try await export("library", waitingOnly: true, fallback: "print-queue.zip") } }
            Button("Share full library") { run { try await export("library", fallback: "lab-studio-swatches.zip") } }
        } label: {
            Label("Batch exports", systemImage: "tray.full")
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .disabled(spools.isEmpty)
    }

    private var queueContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Swatch queue", selection: Binding(get: { queue }, set: { queue = $0; selected = nil })) {
                ForEach(Queue.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            if let spool {
                Button(queue == .printed ? "Move to print queue" : "Mark as printed",
                       systemImage: queue == .printed ? "arrow.uturn.backward" : "checkmark") {
                    run {
                        var values = spool.fields
                        values["swatched"] = .bool(!spool.flag("swatched"))
                        try await studio.save(collection: "filaments", record: spool, fields: values)
                    }
                }
                .disabled(busy || (!studio.online && studio.studioID == nil) || spool.flag("pending"))
            }
            if visible.isEmpty {
                Text(queue == .printed ? "No printed swatches yet." : "The print queue is empty.")
                    .foregroundStyle(.secondary)
            }
            LazyVStack(spacing: 0) {
                ForEach(visible) { item in
                    Button {
                        selected = item.id
                    } label: {
                        HStack(spacing: 12) {
                            PhoneMaterialDot(hex: item.text("color"))
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title).foregroundStyle(.primary)
                                Text(item.text("material")).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if spool?.id == item.id {
                                Image(systemName: "checkmark.circle.fill").foregroundStyle(.tint).accessibilityHidden(true)
                            }
                        }
                        .padding(.vertical, 9)
                        .frame(minHeight: 48)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(spool?.id == item.id ? .isSelected : [])
                    Divider()
                }
            }
        }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await action() }
            catch { issue = error.localizedDescription }
        }
    }

    private func export(_ action: String, waitingOnly: Bool = false, fallback: String) async throws {
        var fields = recipe
        let selectedProfile = action == "swatch" ? profile.choice : nil
        if action == "swatch" {
            try profile.writeFields(into: &fields, using: profiles)
        }
        if waitingOnly { fields["pending_only"] = .bool(true) }
        do {
            file = try await studio.download("exports/" + action, body: fields,
                                             fallback: selectedProfile == nil ? fallback : "swatch.3mf")
        } catch {
            if profile.invalidate(after: error, submitted: selectedProfile) {
                await studio.refresh(force: true)
                throw StudioAPIError.http(409, PhonePrintProfileSelection.reviewMessage)
            }
            throw error
        }
    }
}

nonisolated struct PhonePrintProfileOption: Identifiable, Hashable {
    let id: Int
    let revision: Int
    let title: String
    let studioKey: String

    init?(_ record: StudioRecord, studioKey: String) {
        guard let id = record.recordID, id > 0, let revision = record.version, revision > 0,
              record.fields["print_profile"]?.object != nil, !record.flag("pending") else { return nil }
        self.id = id
        self.revision = revision
        title = record.title
        self.studioKey = studioKey
    }
}

nonisolated struct PhonePrintProfileSelection {
    static let reviewMessage = "The selected print profile changed or is unavailable. Choose a print profile again."

    private(set) var choice: PhonePrintProfileOption?
    private var rejected = false

    mutating func select(_ option: PhonePrintProfileOption?) {
        choice = option
        rejected = false
    }

    func needsReview(using options: [PhonePrintProfileOption]) -> Bool {
        guard let choice else { return false }
        return rejected || !options.contains(choice)
    }

    func writeFields(into fields: inout StudioFields, using options: [PhonePrintProfileOption]) throws {
        guard let choice else { return }
        guard !needsReview(using: options) else { throw StudioAPIError.http(409, Self.reviewMessage) }
        fields["print_profile_id"] = .int(choice.id)
        fields["print_profile_version"] = .int(choice.revision)
    }

    @discardableResult
    mutating func invalidate(after error: any Error, submitted: PhonePrintProfileOption?) -> Bool {
        guard let submitted, submitted == choice,
              let failure = error as? StudioAPIError,
              case .http(let status, let message) = failure else { return false }
        if status == 409 && message.localizedCaseInsensitiveContains("print profile changed") ||
            status == 400 && message.localizedCaseInsensitiveContains("print profile is unavailable") {
            rejected = true
            return true
        }
        return false
    }
}

struct PhonePrintProfilePicker: View {
    @Environment(PhoneStudio.self) private var studio
    @Binding var selection: PhonePrintProfileSelection
    let profiles: [PhonePrintProfileOption]
    var emptyTitle = "Geometry only"

    private enum Entry: Hashable {
        case empty
        case saved(PhonePrintProfileOption)
        case unavailable
    }

    static func options(in studio: PhoneStudio) -> [PhonePrintProfileOption] {
        let studioKey = studio.studioID ?? studio.selectedAddress
        return studio.records("preferences").compactMap { PhonePrintProfileOption($0, studioKey: studioKey) }
    }

    private var entry: Binding<Entry> {
        Binding {
            if selection.needsReview(using: profiles) { return .unavailable }
            return selection.choice.map(Entry.saved) ?? .empty
        } set: { entry in
            switch entry {
            case .empty: selection.select(nil)
            case .saved(let profile): selection.select(profile)
            case .unavailable: break
            }
        }
    }

    var body: some View {
        Picker("Print profile", selection: entry) {
            Text(emptyTitle).tag(Entry.empty)
            if selection.needsReview(using: profiles) {
                Text("Select a profile again").tag(Entry.unavailable)
            }
            ForEach(profiles) { row in
                Text(row.title).tag(Entry.saved(row))
            }
        }
        .pickerStyle(.menu)
        if selection.needsReview(using: profiles) {
            PhoneProblem(message: PhonePrintProfileSelection.reviewMessage)
            Button("Refresh print profiles", systemImage: "arrow.clockwise") {
                Task { await studio.refresh(force: true) }
            }
            .disabled(!studio.online)
        }
    }
}

private struct PhoneSwatchStyle: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let filament: StudioRecord?
    @State private var shape = "medallion"
    @State private var face = "front"
    @State private var relief = "raised"
    @State private var markings: Set<String> = []
    @State private var textFilament = "same"
    @State private var sticker = false
    @State private var version: Int?
    @State private var saving = false
    @State private var issue: String?
    @State private var inscription: StudioFields?

    private let names = [("brand", "Brand"), ("material", "Material"), ("color", "Color name"), ("id", "Filament ID")]
    private var previewColors: [String] {
        let base = filament?.text("color", fallback: "#aba49a") ?? "#aba49a"
        if textFilament == "slicer" { return [base, "#eeeeee"] }
        let accent = studio.records("filaments").first { $0.id == textFilament }?.text("color")
        return accent.map { [base, $0] } ?? [base]
    }
    private var request: StudioFields {
        [
            "style": .string(shape), "sticker": .bool(sticker),
            "mark_face": .string(face), "mark_relief": .string(relief),
            "fields": .array(names.filter { markings.contains($0.0) }.map { .string($0.0) }),
            "text_filament": Int(textFilament).map(StudioValue.int) ?? .string(textFilament),
            "filament_id": .int(filament?.recordID ?? 0),
        ]
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    PhoneMeshStage(resource: "previews/swatch", bodyFields: request, subject: shape,
                                   color: previewColors[0], colors: previewColors, camera: face == "back" ? .bottom : .orbit)
                        .frame(height: 210)
                        .listRowInsets(EdgeInsets())
                }
                Section("Shape and lettering") {
                    Picker("Shape", selection: $shape) {
                        ForEach(PhoneBenchBuilder.shapes, id: \.self) { Text($0.capitalized).tag($0) }
                        ForEach(studio.records("custom-swatches")) { Text($0.title).tag($0.id) }
                    }
                    Picker("Marking face", selection: $face) {
                        Text("Front").tag("front")
                        Text("Back").tag("back")
                    }
                    Picker("Lettering", selection: $relief) {
                        Text("Raised").tag("raised")
                        Text("Recessed").tag("recessed")
                    }
                    Picker("Lettering material", selection: $textFilament) {
                        Text("Same filament").tag("same")
                        Text("Choose in slicer").tag("slicer")
                        ForEach(studio.records("filaments").filter { $0.recordID != nil }) {
                            Text($0.title).tag($0.id)
                        }
                    }
                    Toggle("Sticker recess", isOn: $sticker)
                }
                Section("Markings") {
                    ForEach(names, id: \.0) { key, title in
                        Toggle(title, isOn: Binding(get: { markings.contains(key) }, set: { enabled in
                            if enabled { markings.insert(key) } else { markings.remove(key) }
                        }))
                    }
                }
                if !markings.isEmpty {
                    Section("Printed lettering") {
                        if let inscription {
                            if let error = inscription["error"]?.string { PhoneProblem(message: error) }
                            let lines = inscription["lines"]?.array?.compactMap(\.string) ?? []
                            if !lines.isEmpty {
                                Text(lines.joined(separator: "\n")).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                            }
                            if inscription["shortened"]?.bool == true {
                                Label("The lettering was abbreviated to fit.", systemImage: "textformat.size.smaller")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                            if let missing = inscription["missing"]?.array?.compactMap(\.string), !missing.isEmpty {
                                Text("Missing text: \(missing.joined(separator: ", "))").font(.footnote).foregroundStyle(.secondary)
                            }
                        } else { ProgressView("Checking lettering") }
                    }
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle("Swatch Style")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(saving || version == nil || !studio.online)
                }
            }
        }
        .onAppear {
            let style = studio.swatchStyle
            shape = style["style"]?.string ?? "medallion"
            face = style["mark_face"]?.string ?? "front"
            relief = style["mark_relief"]?.string ?? "raised"
            markings = Set(style["fields"]?.array?.compactMap(\.string) ?? [])
            textFilament = style["text_filament"]?.string ?? style["text_filament"]?.int.map(String.init) ?? "same"
            sticker = style["sticker"]?.bool ?? false
            version = style["version"]?.int
        }
        .interactiveDismissDisabled(saving)
        .task(id: request) { [request] in
            inscription = nil
            guard studio.online, let api = studio.api, !markings.isEmpty else { return }
            let style = request["style"]?.string ?? "medallion"
            var fields = request
            fields["shapes"] = .array([.string(style)])
            do {
                try await Task.sleep(for: .milliseconds(170))
                let result: StudioFields = try await api.write("previews/markings", method: "POST", body: fields)
                guard !Task.isCancelled else { return }
                inscription = result[style]?.object ?? ["error": .string("The studio did not return a lettering preview.")]
            } catch where !Task.isCancelled { inscription = ["error": .string(error.localizedDescription)] }
            catch {}
        }
    }

    private func save() async {
        guard let api = studio.api, let version else { return }
        saving = true
        defer { saving = false }
        do {
            var fields = request
            fields["version"] = .int(version)
            fields["filament_id"] = nil
            let _: StudioFields = try await api.write("swatch-style", method: "PUT", body: fields)
            await studio.refresh(force: true)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private struct PhoneBenchBuilder: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let stand: Bool
    let filament: StudioRecord?
    @State private var included = Set(shapes)
    @State private var layout = "strip"
    @State private var capacity = 12
    @State private var stacks = 1
    @State private var spacing = 4.0
    @State private var clearance = 0.5
    @State private var fill = "full"
    @State private var version: Int?
    @State private var busy = false
    @State private var issue: String?
    @State private var file: URL?

    static let shapes = ["medallion", "viewfinder", "tile", "capsule"]
    private var models: [(key: String, name: String)] {
        Self.shapes.map { ($0, $0.capitalized) } + studio.records("custom-swatches").map { ($0.id, $0.title) }
    }
    private var standFields: StudioFields {
        var fields: StudioFields = [
            "layout": .string(layout), "capacity": .int(capacity),
            "spacing_mm": .double(spacing), "clearance_mm": .double(clearance),
        ]
        if layout == "stacked" { fields["stacks"] = .int(stacks) }
        return fields
    }
    private var fields: StudioFields {
        if stand {
            var payload: StudioFields = ["stand": .object(standFields)]
            payload["house_version"] = studio.swatchStyle["version"]
            return payload
        }
        var payload = studio.swatchStyle
        payload["shapes"] = .array(models.map(\.key).filter(included.contains).map(StudioValue.string))
        payload["filament_id"] = .int(filament?.recordID ?? 0)
        return payload
    }
    private var samples: [StudioRecord] { Array(studio.records("filaments").filter { $0.recordID != nil }.prefix(4)) }
    private var preview: StudioFields? {
        if !stand && included.isEmpty { return nil }
        var payload = fields
        if stand {
            payload["fill"] = .string(fill)
            payload["filament_ids"] = .array(samples.compactMap(\.recordID).map(StudioValue.int))
        }
        return payload
    }
    private var target: String { stand ? "stand" : "comparison" }
    private var material: String { filament?.text("color", fallback: "#aba49a") ?? "#aba49a" }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    PhoneMeshStage(resource: "previews/" + target, bodyFields: preview, subject: target,
                                   color: stand ? "#56544e" : material,
                                   colors: stand ? ["#56544e"] + samples.map { $0.text("color") } : [])
                        .frame(height: 225)
                        .listRowInsets(EdgeInsets())
                }
                if stand {
                    Section("Stand setup") {
                        Picker("Layout", selection: $layout) {
                            ForEach(["strip", "radial", "stacked"], id: \.self) { Text($0.capitalized).tag($0) }
                        }
                        Picker("Capacity", selection: $capacity) {
                            ForEach(Array(Set([6, 12, 24, 48, capacity])).sorted(), id: \.self) { Text("\($0) swatches").tag($0) }
                        }
                        if layout == "stacked" {
                            Picker("Stacks", selection: $stacks) {
                                ForEach([1, 2, 3, 4].filter { capacity % $0 == 0 }, id: \.self) { Text(String($0)).tag($0) }
                            }
                        } else {
                            PhoneNumberField("Slot spacing", value: $spacing, unit: "mm")
                        }
                        PhoneNumberField("Fit clearance", value: $clearance, unit: "mm")
                        Picker("Preview fill", selection: $fill) {
                            ForEach(["full", "half", "empty"], id: \.self) { Text($0.capitalized).tag($0) }
                        }
                    }
                } else {
                    Section("Shapes on the plate") {
                        ForEach(models, id: \.key) { model in
                            Toggle(model.name, isOn: Binding(get: { included.contains(model.key) }, set: { enabled in
                                if enabled { included.insert(model.key) } else { included.remove(model.key) }
                            }))
                        }
                    }
                }
                Section {
                    Button(stand ? "Share STL" : "Share 3MF", systemImage: "square.and.arrow.up") {
                        run {
                            let fallback = stand ? "swatch-stand.stl" : "swatch-comparison.3mf"
                            file = try await studio.download("exports/" + target, body: fields, fallback: fallback)
                        }
                    }
                    .disabled(preview == nil)
                    if stand {
                        Button("Save stand settings") { run { try await saveStand() } }.disabled(version == nil)
                    }
                }
                .disabled(!studio.online || busy)
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle(stand ? "Stand Maker" : "Print Comparison")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $file))
        }
        .onAppear {
            if stand {
                let settings = studio.standStyle
                version = settings["version"]?.int
                layout = settings["layout"]?.string ?? "strip"
                stacks = max(1, settings["stacks"]?.int ?? 1)
                let count = settings["count"]?.int ?? 12
                capacity = layout == "stacked" ? count * stacks : count
                spacing = settings["spacing_mm"]?.number ?? 4
                clearance = settings["clearance_mm"]?.number ?? 0.5
            }
        }
        .onChange(of: capacity) { if capacity % stacks != 0 { stacks = 1 } }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do { try await action() }
            catch { issue = error.localizedDescription }
        }
    }

    private func saveStand() async throws {
        guard let api = studio.api, let expected = version else { throw StudioAPIError.retry }
        var values = standFields
        values["version"] = .int(expected)
        let saved: StudioFields = try await api.write("stand-style", method: "PUT", body: values)
        version = saved["version"]?.int
        await studio.refresh(force: true)
    }
}

struct PhoneMeshStage: View {
    @Environment(PhoneStudio.self) private var studio
    let resource: String
    let bodyFields: StudioFields?
    let subject: String
    let color: String
    var colors: [String] = []
    var camera: StudioSTLCamera = .orbit
    var onMeshChange: ((Data?) -> Void)? = nil
    @State private var result: ResultMesh?
    @State private var issue: String?

    private struct Request: Equatable {
        let origin: URL?
        let resource: String
        let subject: String
        let body: StudioFields?
    }
    private struct ResultMesh {
        let request: Request
        let data: Data
    }
    private var request: Request {
        Request(origin: studio.online ? studio.api?.origin : nil, resource: resource, subject: subject, body: bodyFields)
    }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 22).fill(PhoneColor.panel)
            if let result, result.request.subject == subject, bodyFields != nil {
                StudioSTLPreview(data: result.data, colorHex: color, partColors: colors, camera: camera)
                    .clipShape(RoundedRectangle(cornerRadius: 22))
                if issue == nil && request.origin != nil && result.request != request {
                    ProgressView().padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                }
            } else if request.origin != nil && bodyFields != nil && issue == nil {
                ProgressView("Rendering model")
            } else {
                ContentUnavailableView(bodyFields == nil ? "Choose a model" : "Preview unavailable",
                                       systemImage: "cube",
                                       description: Text(issue ?? (request.origin == nil ? "Connect to preview a model." : "")))
            }
        }
        .overlay(alignment: .bottom) {
            if result?.request.subject == subject, let issue {
                Text(issue).font(.caption).foregroundStyle(.secondary).padding(8)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
                    .padding(8)
            }
        }
        .task(id: request) { [request] in
            issue = nil
            if request.origin != nil || result?.request.body != request.body {
                onMeshChange?(nil)
            }
            guard let api = studio.api, request.origin != nil, let body = request.body else { return }
            do {
                try await Task.sleep(for: .milliseconds(180))
                let requestBody = try JSONEncoder().encode(body)
                let preview = try await api.transfer(request.resource, method: "POST", body: requestBody)
                guard !Task.isCancelled else { return }
                result = ResultMesh(request: request, data: preview.data)
                onMeshChange?(preview.data)
            } catch where !Task.isCancelled {
                issue = error.localizedDescription
            } catch {}
        }
    }
}

struct PhoneMaterialDot: View {
    let hex: String
    var body: some View {
        Circle()
            .fill(PhoneColor.filament(hex))
            .overlay { Circle().strokeBorder(.primary.opacity(0.15)) }
            .frame(width: 22, height: 22)
            .accessibilityHidden(true)
    }
}

struct PhoneNumberField: View {
    let title: String
    @Binding var value: Double
    let unit: String

    init(_ title: String, value: Binding<Double>, unit: String) {
        self.title = title
        self._value = value
        self.unit = unit
    }

    var body: some View {
        LabeledContent(title) {
            HStack {
                TextField(title, value: $value, format: .number.precision(.fractionLength(0...3)))
                    .multilineTextAlignment(.trailing)
                    #if os(iOS)
                    .keyboardType(.numbersAndPunctuation)
                    #endif
                Text(unit).foregroundStyle(.secondary)
            }
            .frame(maxWidth: 120)
        }
    }
}

private enum PhoneSwatchImport {
    static func read(_ urls: [URL]) async throws -> StudioFields {
        let meshes = urls.filter { $0.pathExtension.lowercased() == "stl" }
        guard meshes.count == 1, let mesh = meshes.first else {
            throw StudioAPIError.http(400, "Select one STL and its optional matching .swatch.json.")
        }
        let name = mesh.deletingPathExtension().lastPathComponent
        var fields: StudioFields = ["name": .string(name)]
        fields["stl_base64"] = .string(try await PhoneLocalFile.read(mesh).base64EncodedString())
        if let guide = urls.first(where: { $0 != mesh }) {
            guard urls.count == 2, guide.lastPathComponent.caseInsensitiveCompare(name + ".swatch.json") == .orderedSame else {
                throw StudioAPIError.http(400, "The marking guide must have the same base name as the STL.")
            }
            fields["template"] = try await JSONDecoder().decode(StudioValue.self, from: PhoneLocalFile.read(guide))
        }
        return fields
    }
}

nonisolated enum PhoneLocalFile {
    @concurrent static func read(_ url: URL) async throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        if let count = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, count > 2 * 1024 * 1024 {
            throw StudioAPIError.http(400, "Choose a file up to 2 MB.")
        }
        let data = try Data(contentsOf: url)
        guard data.count <= 2 * 1024 * 1024 else {
            throw StudioAPIError.http(400, "Choose a file up to 2 MB.")
        }
        return data
    }
}
