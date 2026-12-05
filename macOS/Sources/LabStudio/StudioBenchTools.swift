import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct StudioBenchTools: View {
    enum Tool: String, Identifiable {
        case stand = "Stand Maker"
        case comparison = "Print Comparison"
        var id: String { rawValue }
    }

    @Environment(\.dismiss) private var dismiss
    var studio: StudioWorkspace
    let tool: Tool
    let filament: StudioRecord?
    @State private var shapes: Set<String> = ["medallion", "viewfinder", "tile", "capsule"]
    @State private var layout = "strip"
    @State private var capacity = 12
    @State private var stacks = 1
    @State private var spacing = 4.0
    @State private var clearance = 0.5
    @State private var fill = "full"
    @State private var rendered: RenderedPreview?
    @State private var status: String?
    @State private var problem: String?
    @State private var busy = false

    private let stockShapes = ["medallion", "viewfinder", "tile", "capsule"]
    private var custom: [StudioRecord] { studio.records("custom-swatches") }
    private var colors: [String] {
        let base = filament?.text("color", fallback: "#938f84") ?? "#938f84"
        let accent = studio.swatchStyle["text_filament"]?.int.flatMap { id in
            studio.records("filaments").first { $0.recordID == id }?.text("color", fallback: "#eeeee8")
        }
        return [base, accent ?? base]
    }
    private var samples: [StudioRecord] { Array(studio.records("filaments").filter { $0.recordID != nil }.prefix(4)) }

    private var stand: StudioFields {
        var values: StudioFields = ["layout": .string(layout), "capacity": .int(capacity),
                                    "spacing_mm": .double(spacing), "clearance_mm": .double(clearance)]
        if layout == "stacked" { values["stacks"] = .int(stacks) }
        return values
    }
    private var payload: StudioFields {
        if tool == .stand {
            var data: StudioFields = ["stand": .object(stand)]
            data["house_version"] = studio.swatchStyle["version"]
            return data
        }
        var data = studio.swatchStyle
        data["shapes"] = .array((stockShapes + custom.map(\.id)).filter(shapes.contains).map(StudioValue.string))
        data["filament_id"] = .int(filament?.recordID ?? 0)
        return data
    }
    private var preview: StudioFields {
        var data = payload
        if tool == .stand {
            data["fill"] = .string(fill)
            data["filament_ids"] = .array(fill == "empty" ? [] : samples.compactMap(\.recordID).map(StudioValue.int))
        }
        return data
    }
    private var key: String { tool == .stand ? "stand" : "comparison" }
    private var hasSelection: Bool { tool == .stand || !shapes.isEmpty }
    private var previewRequest: PreviewRequest {
        PreviewRequest(payload: preview, available: hasSelection && studio.online)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text(tool.rawValue).font(.title2.bold())
            Group {
                if hasSelection, let rendered {
                    StudioSTLPreview(data: rendered.data, colorHex: tool == .stand ? "#56544e" : colors[0],
                                     partColors: tool == .stand ? ["#56544e"] + samples.map { $0.text("color") } : colors)
                        .overlay(alignment: .topTrailing) {
                            if previewRequest.available && rendered.request != previewRequest && problem == nil {
                                ProgressView().controlSize(.small).padding(12)
                                    .accessibilityLabel("Updating model preview")
                            }
                        }
                } else if previewRequest.available && problem == nil {
                    ProgressView().controlSize(.small)
                } else {
                    ContentUnavailableView("Model Preview", systemImage: "cube",
                                           description: Text(problem ?? (hasSelection ? "Reconnect to generate this model." : "Choose at least one shape.")))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 275)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 12))
            if let status { Text(status).foregroundStyle(.secondary) }
            if let problem { Text(problem).foregroundStyle(.orange) }
            if tool == .stand { standFields } else { shapeFields }
            HStack {
                Button("Done", role: .cancel) { dismiss() }
                Spacer()
                if tool == .stand {
                    Button("Save Settings") { run { try await saveStand() } }.disabled(busy || !studio.online)
                }
                Button(tool == .stand ? "Save STL…" : "Save 3MF…") {
                    run { try await download() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(busy || rendered?.request != previewRequest)
            }
        }
        .padding(24)
        .frame(width: 600)
        .onAppear(perform: restore)
        .onChange(of: capacity) { if capacity % stacks != 0 { stacks = 1 } }
        .task(id: previewRequest) { [request = previewRequest] in
            guard request.available, let api = studio.api else { return }
            problem = nil
            do {
                try await Task.sleep(for: .milliseconds(170))
                let result = try await api.transfer("previews/" + key, method: "POST", body: JSONEncoder().encode(request.payload))
                guard !Task.isCancelled else { return }
                rendered = RenderedPreview(request: request, data: result.data)
                status = result.response.value(forHTTPHeaderField: "X-Stand-Size")?
                    .split(separator: ",").joined(separator: " × ").appending(" mm")
                problem = nil
            } catch where !Task.isCancelled {
                problem = error.localizedDescription
            } catch {}
        }
    }

    private struct PreviewRequest: Equatable {
        let payload: StudioFields
        let available: Bool
    }

    private struct RenderedPreview {
        let request: PreviewRequest
        let data: Data
    }

    private var standFields: some View {
        Form {
            Picker("Layout", selection: $layout) {
                ForEach(["strip", "radial", "stacked"], id: \.self) { Text($0.capitalized).tag($0) }
            }
            Picker("Capacity", selection: $capacity) {
                ForEach([6, 12, 24, 48], id: \.self) { Text("\($0) swatches").tag($0) }
            }
            if layout == "stacked" {
                Picker("Stacks", selection: $stacks) {
                    ForEach([1, 2, 3, 4].filter { capacity % $0 == 0 }, id: \.self) { Text(String($0)).tag($0) }
                }
            } else {
                TextField("Slot spacing (mm)", value: $spacing, format: .number)
            }
            TextField("Fit clearance (mm)", value: $clearance, format: .number)
            Picker("Preview fill", selection: $fill) {
                ForEach(["full", "half", "empty"], id: \.self) { Text($0.capitalized).tag($0) }
            }
        }
    }

    private var shapeFields: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), alignment: .leading)]) {
                ForEach(stockShapes, id: \.self) { shape($0, $0.capitalized) }
                ForEach(custom) { shape($0.id, $0.title) }
            }
        }
        .frame(maxHeight: 120)
    }

    private func shape(_ id: String, _ title: String) -> some View {
        Toggle(title, isOn: Binding(
            get: { shapes.contains(id) },
            set: { enabled in if enabled { shapes.insert(id) } else { shapes.remove(id) } }
        ))
    }

    private func restore() {
        guard tool == .stand else { return }
        let saved = studio.standStyle
        layout = saved["layout"]?.string ?? "strip"
        let count = saved["count"]?.int ?? 12
        stacks = saved["stacks"]?.int ?? 1
        let total = layout == "stacked" ? count * stacks : count
        capacity = [6, 12, 24, 48].first { $0 >= total } ?? 48
        spacing = saved["spacing_mm"]?.number ?? 4
        clearance = saved["clearance_mm"]?.number ?? 0.5
    }

    private func run(_ action: @escaping () async throws -> Void) {
        busy = true
        Task {
            defer { busy = false }
            do { try await action() }
            catch { problem = error.localizedDescription }
        }
    }

    private func saveStand() async throws {
        guard let api = studio.api, let version = studio.standStyle["version"] else { throw StudioAPIError.retry }
        var fields = stand
        fields["version"] = version
        let _: StudioFields = try await api.write("stand-style", method: "PUT", body: fields)
        await studio.refresh(force: true)
        status = "Stand settings saved"
    }

    private func download() async throws {
        guard let api = studio.api else { throw StudioAPIError.retry }
        let panel = NSSavePanel()
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = tool == .stand ? "swatch-stand.stl" : "swatch-comparison.3mf"
        guard panel.runModal() == .OK, let destination = panel.url else { return }
        let result = try await api.transfer("exports/" + key, method: "POST", body: JSONEncoder().encode(payload))
        try result.data.write(to: destination, options: .atomic)
        status = "Saved " + destination.lastPathComponent
    }
}

func importStudioSwatch(using api: StudioAPI) async throws -> StudioRecord? {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = false
    panel.allowsMultipleSelection = true
    panel.allowedContentTypes = [UTType(filenameExtension: "stl") ?? .data, .json]
    panel.message = "Select an STL and its optional matching .swatch.json."
    guard panel.runModal() == .OK, let mesh = panel.urls.first(where: { $0.pathExtension.lowercased() == "stl" }) else { return nil }
    guard panel.urls.filter({ $0.pathExtension.lowercased() == "stl" }).count == 1 else {
        throw StudioAPIError.http(0, "Import one STL at a time.")
    }
    let data = try Data(contentsOf: mesh)
    guard data.count <= 2 * 1024 * 1024 else {
        throw StudioAPIError.http(0, "Choose an STL up to 2 MB.")
    }
    let name = mesh.deletingPathExtension().lastPathComponent
    var fields: StudioFields = ["name": .string(name), "stl_base64": .string(data.base64EncodedString())]
    if let companion = panel.urls.first(where: { $0.lastPathComponent.caseInsensitiveCompare(name + ".swatch.json") == .orderedSame }) {
        fields["template"] = try JSONDecoder().decode(StudioValue.self, from: Data(contentsOf: companion))
    } else if panel.urls.count > 1 {
        throw StudioAPIError.http(0, "The marking guide must have the same base name as the STL.")
    }
    return try await api.write("custom-swatches", method: "POST", body: fields)
}
