import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct NativeStudioPage: View {
    let page: StudioPage
    var studio: StudioWorkspace
    var openCatalog: (() -> Void)? = nil

    var body: some View {
        switch page {
        case .bench: StudioBenchView(studio: studio)
        case .catalog: StudioCatalogView(studio: studio)
        case .surfaces: StudioSurfacesView(studio: studio)
        default: StudioRecordsView(page: page, studio: studio, openCatalog: openCatalog)
        }
    }
}

extension Color {
    init(studioHex: String) {
        let number = UInt32(studioHex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x888888
        self.init(red: Double((number >> 16) & 255) / 255,
                  green: Double((number >> 8) & 255) / 255,
                  blue: Double(number & 255) / 255)
    }
}

struct StudioBenchView: View {
    var studio: StudioWorkspace
    @State private var selected: String?
    @State private var preview: SwatchPreview?
    @State private var previewIssue: String?
    @State private var issue: String?
    @State private var busy = false
    @State private var editingStyle = false
    @State private var tool: StudioBenchTools.Tool?
    private var spools: [StudioRecord] { studio.records("filaments") }
    private var spool: StudioRecord? { spools.first { $0.id == selected } }
    private var colorHex: String { spool?.text("color", fallback: "#aca8a1") ?? "#aca8a1" }
    private var styleTitle: String {
        let name = studio.swatchStyle["style"]?.string ?? "medallion"
        return studio.records("custom-swatches").first { $0.id == name }?.title ?? name.capitalized
    }
    private var sample: StudioFields {
        var values: StudioFields = ["filament_id": .int(spool?.recordID ?? 0)]
        if let version = studio.swatchStyle["version"] { values["house_version"] = version }
        return values
    }
    private var materialColors: [String] {
        guard let accentID = studio.swatchStyle["text_filament"]?.int,
              let accent = spools.first(where: { $0.recordID == accentID }) else { return [colorHex] }
        return [colorHex, accent.text("color", fallback: "#ece9e2")]
    }

    private var meshRequest: MeshRequest {
        MeshRequest(values: sample, online: studio.online, version: spool?.version)
    }

    var body: some View {
        HSplitView {
            List(selection: $selected) {
                queue("To Print", spools.filter { !$0.flag("swatched") })
                queue("Printed", spools.filter { $0.flag("swatched") })
            }
            .frame(minWidth: 180, idealWidth: 235, maxWidth: 300)
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    HStack {
                        VStack(alignment: .leading, spacing: 5) {
                            Text(styleTitle).font(.largeTitle.weight(.semibold))
                            Text(spool?.title ?? "Sample swatch").foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button("Swatch Style", systemImage: "slider.horizontal.3") { editingStyle = true }
                            .disabled(!studio.online)
                    }
                    Group {
                        if let preview, preview.request.values["filament_id"] == sample["filament_id"] {
                            StudioSTLPreview(data: preview.data, colorHex: colorHex, partColors: materialColors)
                                .overlay(alignment: .topTrailing) {
                                    if studio.online && preview.request != meshRequest && previewIssue == nil {
                                        ProgressView().controlSize(.small).padding(12)
                                            .accessibilityLabel("Updating swatch preview")
                                    }
                                }
                        } else if studio.online && previewIssue == nil {
                            ProgressView()
                        } else {
                            ContentUnavailableView("Swatch Preview", systemImage: "cube",
                                                   description: Text(previewIssue ?? "Reconnect to generate this model."))
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 340)
                    .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 16))
                    HStack {
                        Button("Save Swatch…", systemImage: "square.and.arrow.down") {
                            perform { try await export("swatch", fields: sample, defaultName: "swatch.stl") }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(preview?.request != meshRequest)
                        if !studio.demo {
                            Button("Open in Slicer", systemImage: "printer") {
                                perform { try await export("swatch", fields: sample, defaultName: "swatch.stl", open: true) }
                            }
                            .disabled(preview?.request != meshRequest)
                        }
                        if let spool {
                            Button(spool.flag("swatched") ? "Return to Queue" : "Mark Printed") {
                                var fields = spool.fields
                                fields["swatched"] = .bool(!spool.flag("swatched"))
                                perform { try await studio.save(collection: "filaments", record: spool, fields: fields) }
                            }
                            .disabled(spool.flag("pending"))
                        }
                    }
                    .disabled(busy || !studio.online)
                    HStack {
                        Button("Stand Maker", systemImage: "rectangle.split.3x1") { tool = .stand }
                        Button("Print Comparison", systemImage: "square.grid.2x2") { tool = .comparison }
                        Button("Import Custom Shape…", systemImage: "square.and.arrow.down.on.square") {
                            perform {
                                guard let api = studio.api else { throw StudioAPIError.retry }
                                if try await importStudioSwatch(using: api) != nil {
                                    await studio.refresh(force: true)
                                    editingStyle = true
                                }
                            }
                        }
                    }
                    .disabled(busy || !studio.online)
                    Menu("Batch Downloads") {
                        Button("Save Full Library…") {
                            perform { try await export("library", fields: sample, defaultName: "lab-studio-swatches.zip") }
                        }
                        Button("Save Print Queue…") {
                            perform {
                                var settings = sample
                                settings["pending_only"] = .bool(true)
                                try await export("library", fields: settings, defaultName: "lab-studio-to-print.zip")
                            }
                        }
                    }
                    .fixedSize()
                    .disabled(busy || !studio.online || spools.isEmpty)
                    if let issue = issue ?? previewIssue { Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(.orange) }
                }
                .padding(26)
            }
            .frame(minWidth: 400)
        }
        .sheet(isPresented: $editingStyle) { StudioSwatchStyleEditor(studio: studio) }
        .sheet(item: $tool) { StudioBenchTools(studio: studio, tool: $0, filament: spool) }
        .task(id: meshRequest) { [request = meshRequest] in
            previewIssue = nil
            guard request.online, let api = studio.api else { return }
            do {
                let body = try JSONEncoder().encode(request.values)
                let result = try await api.transfer("previews/swatch", method: "POST", body: body)
                guard !Task.isCancelled else { return }
                preview = SwatchPreview(request: request, data: result.data)
            } catch where !Task.isCancelled { previewIssue = error.localizedDescription }
            catch {}
        }
    }

    private struct MeshRequest: Equatable {
        let values: StudioFields
        let online: Bool
        let version: Int?
    }

    private struct SwatchPreview {
        let request: MeshRequest
        let data: Data
    }

    private func queue(_ title: String, _ rows: [StudioRecord]) -> some View {
        Section(title) {
            if rows.isEmpty { Text("Empty").foregroundStyle(.secondary) }
            ForEach(rows) { row in
                Label {
                    Text(row.title).lineLimit(1)
                } icon: {
                    Circle().fill(Color(studioHex: row.text("color"))).frame(width: 12, height: 12)
                }
                .tag(row.id)
            }
        }
    }

    private func perform(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do { try await action() }
            catch { issue = error.localizedDescription }
        }
    }

    private func export(_ action: String, fields: StudioFields, defaultName: String, open: Bool = false) async throws {
        guard let api = studio.api, studio.online else { throw StudioAPIError.retry }
        let result = try await api.transfer("exports/" + action, method: "POST", body: JSONEncoder().encode(fields))
        let title = Self.fileName(result.response, fallback: defaultName)
        if open {
            _ = try await StudioLocalSlicer.open(result.data, response: result.response, fallback: title)
        } else {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = title
            panel.canCreateDirectories = true
            if panel.runModal() == .OK, let destination = panel.url {
                try result.data.write(to: destination, options: .atomic)
            }
        }
    }

    private static func fileName(_ response: HTTPURLResponse, fallback: String) -> String {
        let title = (response.suggestedFilename as NSString?)?.lastPathComponent
        return title.flatMap { $0.contains(".") && !$0.hasPrefix(".") ? $0 : nil } ?? fallback
    }
}

private struct StudioSwatchStyleEditor: View {
    @Environment(\.dismiss) private var dismiss
    var studio: StudioWorkspace
    @State private var style = ""
    @State private var face = "front"
    @State private var relief = "raised"
    @State private var fields: Set<String> = []
    @State private var sticker = false
    @State private var textFilament = "same"
    @State private var version: Int?
    @State private var issue: String?
    @State private var saving = false

    private let labels = [("brand", "Brand"), ("material", "Material"), ("name", "Color name"), ("id", "Filament ID")]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Swatch Style").font(.title2.bold())
            Form {
                Picker("Shape", selection: $style) {
                    ForEach(["medallion", "viewfinder", "tile", "capsule"], id: \.self) {
                        Text($0.capitalized).tag($0)
                    }
                    ForEach(studio.records("custom-swatches")) { Text($0.title).tag($0.id) }
                }
                Picker("Marking face", selection: $face) { Text("Front").tag("front"); Text("Back").tag("back") }
                Picker("Lettering", selection: $relief) { Text("Raised").tag("raised"); Text("Recessed").tag("recessed") }
                ForEach(labels, id: \.0) { key, title in
                    Toggle(title, isOn: Binding(
                        get: { fields.contains(key) },
                        set: { checked in if checked { fields.insert(key) } else { fields.remove(key) } }
                    ))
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
            if let issue { Text(issue).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                Button("Save Style") { Task { await save() } }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .disabled(saving || version == nil)
            }
        }
        .padding(24)
        .frame(width: 420)
        .onAppear {
            let current = studio.swatchStyle
            version = current["version"]?.int
            style = current["style"]?.string ?? "medallion"
            face = current["mark_face"]?.string ?? "front"
            relief = current["mark_relief"]?.string ?? "raised"
            fields = Set(current["fields"]?.array?.compactMap(\.string) ?? [])
            sticker = current["sticker"]?.bool ?? false
            textFilament = current["text_filament"]?.string ?? current["text_filament"]?.int.map(String.init) ?? "same"
        }
    }

    private func save() async {
        guard let version, let api = studio.api, studio.online else { return }
        saving = true
        defer { saving = false }
        do {
            let values: StudioFields = [
                "version": .int(version), "style": .string(style), "sticker": .bool(sticker),
                "mark_face": .string(face), "mark_relief": .string(relief),
                "fields": .array(labels.compactMap { fields.contains($0.0) ? .string($0.0) : nil }),
                "text_filament": Int(textFilament).map(StudioValue.int) ?? .string(textFilament)
            ]
            let _: StudioFields = try await api.write("swatch-style", method: "PUT", body: values)
            await studio.refresh(force: true)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private struct StudioCatalog: Decodable {
    let materials: [StudioRecord]
    let profiles: [StudioRecord]
}

struct StudioCatalogView: View {
    var studio: StudioWorkspace
    @State private var catalog: StudioCatalog?
    @State private var key: String?
    @State private var filter = ""
    @State private var vendor = ""
    @State private var color = ""
    @State private var packageIndex = 0
    @State private var issue: String?
    @State private var status: String?
    @State private var adding = false

    private var entries: [StudioRecord] {
        (catalog?.materials ?? []).filter { row in
            (vendor.isEmpty || row.text("maker") == vendor) &&
            (filter.isEmpty || [row.title, row.text("maker"), row.text("material"), row.text("finish")]
                .joined(separator: " ").localizedCaseInsensitiveContains(filter)
             || (row.fields["colors"]?.object ?? [:]).keys.contains { $0.localizedCaseInsensitiveContains(filter) })
        }
    }
    private var line: StudioRecord? { entries.first { $0.id == key } }
    private var packages: [StudioFields] { line?.fields["options"]?.array?.compactMap(\.object) ?? [] }
    private var package: StudioFields? { packages.indices.contains(packageIndex) ? packages[packageIndex] : packages.first }
    private var shades: [String] { line?.fields["colors"]?.object?.keys.sorted() ?? [] }
    private var allowedShades: [String] {
        let offered = package?["colors"]?.array?.compactMap(\.string) ?? []
        return offered.isEmpty ? shades : offered.sorted()
    }
    private var catalogCarrier: StudioRecord? {
        guard let id = package?["profile_id"]?.string else { return nil }
        return catalog?.profiles.first { $0.id == id }
    }
    private var displayColor: String {
        line?.fields["colors"]?.object?[color]?.string ?? "#a09d96"
    }

    var body: some View {
        HSplitView {
            VStack(spacing: 8) {
                TextField("Find filament", text: $filter)
                    .textFieldStyle(.roundedBorder)
                Picker("Maker", selection: $vendor) {
                    Text("All Makers").tag("")
                    ForEach(Array(Set(catalog?.materials.map { $0.text("maker") }.filter { !$0.isEmpty } ?? [])).sorted(), id: \.self) {
                        Text($0).tag($0)
                    }
                }
                List(entries, selection: $key) { line in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(line.title)
                        Text(line.text("maker") + " · " + line.text("material"))
                            .font(.caption).foregroundStyle(.secondary)
                    }.tag(line.id)
                }
            }
            .padding(.top, 10)
            .padding(.horizontal, 10)
            .frame(minWidth: 210, idealWidth: 290, maxWidth: 355)
            if let line {
                ScrollView {
                    VStack(alignment: .leading, spacing: 15) {
                        Text(line.title).font(.largeTitle.weight(.semibold))
                        Text(line.text("maker") + " · " + line.text("finish", fallback: line.text("material")))
                            .foregroundStyle(.secondary)
                        StudioSpoolPreview(colorHex: displayColor, finish: line.text("finish"), fill: 1, interactive: true,
                                           filamentDiameter: package?["diameter_mm"]?.number,
                                           profileJSON: catalogCarrier.flatMap { try? JSONEncoder().encode($0) })
                            .frame(minHeight: 345)
                            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 16))
                        Picker("Package", selection: $packageIndex) {
                            ForEach(packages.indices, id: \.self) { index in
                                Text(packageTitle(packages[index])).tag(index)
                            }
                        }
                        Picker("Shade", selection: $color) {
                            ForEach(allowedShades, id: \.self) { Text($0).tag($0) }
                        }
                        Button("Add to Filament Library", systemImage: "plus") {
                            Task { await add(line) }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(adding || color.isEmpty)
                        if let status { Text(status).foregroundStyle(.secondary) }
                        if let issue { Text(issue).foregroundStyle(.orange) }
                    }
                    .padding(25)
                }
                .frame(minWidth: 410)
            } else {
                ContentUnavailableView("Filament Catalog", systemImage: "swatchpalette",
                                       description: Text(issue ?? (catalog == nil ? "Loading the studio catalog…" : "Select a material to inspect its colors and packaging.")))
                    .frame(minWidth: 410)
            }
        }
        .task(id: studio.online) {
            guard studio.online, let api = studio.api else { return }
            do {
                catalog = try await api.read("filament-catalog")
                if key == nil { key = entries.first?.id }
            } catch where !Task.isCancelled { issue = error.localizedDescription }
            catch {}
        }
        .onChange(of: key) {
            packageIndex = 0
            color = allowedShades.first ?? ""
            issue = nil
            status = nil
        }
        .onChange(of: packageIndex) {
            if !allowedShades.contains(color) { color = allowedShades.first ?? "" }
        }
    }

    private func packageTitle(_ values: StudioFields) -> String {
        let id = values["profile_id"]?.string ?? ""
        let profile = catalog?.profiles.first { $0.id == id }
        let name = profile?.fields["name"]?.string ?? profile?.fields["format"]?.string?.capitalized ?? id
        let diameter = values["diameter_mm"]?.number.map { " · " + $0.formatted() + " mm" } ?? ""
        return name + diameter
    }

    private func add(_ line: StudioRecord) async {
        adding = true
        defer { adding = false }
        do {
            var values: StudioFields = ["name": .string(color), "material": .string(line.text("material")),
                                        "brand": .string(line.text("maker")), "finish": .string(line.text("finish")),
                                        "color": .string(displayColor), "material_id": .string(line.id)]
            values["profile_id"] = package?["profile_id"]
            values["diameter_mm"] = package?["diameter_mm"]
            try await studio.save(collection: "filaments", record: nil, fields: values)
            status = studio.message
            issue = nil
        } catch { issue = error.localizedDescription }
    }
}
