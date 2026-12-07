import SwiftUI

private nonisolated struct ReusableSpoolDesign: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let description: String
    let diameter: Double
    let width: Double
    let hub: Double
    let gap: Double
    let revision: Int
    let assembly: String

    func resource(_ file: String) -> String { "spool-designs/\(id)/\(file)" }
    var filename: String { "Lab-\(id)-R\(revision)" }
}

private nonisolated struct ReusableSpoolCatalog: Decodable, Sendable {
    let designs: [ReusableSpoolDesign]
    let canPrepare: Bool

    enum CodingKeys: String, CodingKey {
        case designs
        case canPrepare = "can_prepare"
    }
}

struct PhoneSpoolMaker: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var fetched: LoadedCatalog?
    @State private var designID: String?
    @State private var mode = ModelView.assembled
    @State private var preparation: Preparation?
    @State private var file: URL?
    @State private var transferring = false
    @State private var loadIssue: String?
    @State private var shareIssue: String?
    @State private var retry = 0

    private enum ModelView: String, CaseIterable {
        case assembled, exploded
        var title: String { rawValue.capitalized }
    }

    private struct LoadRequest: Equatable {
        let connection: UUID
        let online: Bool
        let retry: Int
    }

    private struct LoadedCatalog {
        let connection: UUID
        let value: ReusableSpoolCatalog
    }

    private struct Preparation: Identifiable {
        let id = UUID()
        let design: ReusableSpoolDesign
        let connection: UUID
    }

    private var request: LoadRequest {
        LoadRequest(connection: studio.connectionID, online: studio.online && !studio.opening, retry: retry)
    }

    private var catalog: ReusableSpoolCatalog? {
        fetched?.connection == studio.connectionID ? fetched?.value : nil
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if let catalog, let design = catalog.designs.first(where: { $0.id == designID }) ?? catalog.designs.first {
                    if !request.online { PhoneTag(title: "Offline", icon: "wifi.slash") }
                    preview(design)
                    Picker("Design", selection: Binding(get: { design.id }, set: { designID = $0 })) {
                        ForEach(catalog.designs) { Text($0.name).tag($0.id) }
                    }
                    .pickerStyle(.segmented)
                    Text(design.description).foregroundStyle(.secondary)
                    specifications(design)
                    actions(design, canPrepare: catalog.canPrepare)
                    DisclosureGroup("Assembly") {
                        Text(design.assembly).padding(.top, 8).foregroundStyle(.secondary)
                    }
                    if let loadIssue { PhoneProblem(message: loadIssue) }
                    if let shareIssue { PhoneProblem(message: shareIssue) }
                } else if let loadIssue {
                    ContentUnavailableView {
                        Label("Spool maker unavailable", systemImage: "circle.hexagongrid")
                    } description: {
                        Text(loadIssue)
                    } actions: {
                        if request.online { Button("Try again") { retry &+= 1 } }
                    }
                } else {
                    ProgressView("Loading spool designs").frame(maxWidth: .infinity).padding(.vertical, 50)
                }
            }
            .padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Spool maker")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: request) { [request] in await load(request) }
        .refreshable {
            await studio.refresh(force: true)
            await load(request)
        }
        .sheet(item: $preparation) { context in
            PhoneReusableSpoolProject(design: context.design, connection: context.connection)
        }
        .modifier(PhoneShare(url: $file))
        .sensoryFeedback(.selection, trigger: mode)
    }

    private func preview(_ design: ReusableSpoolDesign) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            PhoneMeshStage(resource: design.resource(mode.rawValue), bodyFields: [:], subject: design.filename,
                           color: "#676b70", method: .get)
                .frame(height: 295)
                .accessibilityLabel("\(design.name) spool, \(mode.title)")
            if dynamicTypeSize.isAccessibilitySize {
                modePicker.pickerStyle(.menu)
            } else {
                modePicker.pickerStyle(.segmented)
            }
        }
    }

    private var modePicker: some View {
        Picker("Model view", selection: $mode) {
            ForEach(ModelView.allCases, id: \.self) { Text($0.title).tag($0) }
        }
    }

    private func specifications(_ design: ReusableSpoolDesign) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            LabeledContent("Lock", value: "Rev \(design.revision) · Press to release")
            LabeledContent("Rim diameter", value: "\(measure(design.diameter)) mm")
            LabeledContent("Assembled width", value: "\(measure(design.width)) mm")
            LabeledContent("Refill hub", value: "Ø \(measure(design.hub)) × \(measure(design.gap)) mm")
            Text("Sized for a notched refill core about 82 mm inside and 60 mm wide. Measure your core before printing.")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func measure(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0...2)))
    }

    private func actions(_ design: ReusableSpoolDesign, canPrepare: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if canPrepare {
                Button("Prepare plates", systemImage: "square.stack.3d.up") {
                    preparation = Preparation(design: design, connection: studio.connectionID)
                }
                .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill)
            }
            Button("Share STL kit", systemImage: "square.and.arrow.up") {
                let source = studio.connectionID
                Task { await share(design.resource("kit"), fallback: design.filename + "-spool.zip", from: source) }
            }
            Button("Share lock test STL", systemImage: "square.and.arrow.up") {
                let source = studio.connectionID
                Task { await share(design.resource("lock-test"), fallback: design.filename + "-lock-test.stl", from: source) }
            }
            Text("The lock test puts both hubs on one plate.").font(.footnote).foregroundStyle(.secondary)
        }
        .buttonStyle(.bordered)
        .disabled(!request.online || transferring)
    }

    private func load(_ started: LoadRequest) async {
        guard started == request, !Task.isCancelled else { return }
        loadIssue = nil
        guard started.online, let api = studio.api else {
            if catalog == nil { loadIssue = "Connect to Studio to browse spool designs." }
            return
        }
        do {
            let result: ReusableSpoolCatalog = try await api.read("spool-designs")
            guard !Task.isCancelled, started == request else { return }
            guard !result.designs.isEmpty else { throw StudioAPIError.response }
            fetched = LoadedCatalog(connection: started.connection, value: result)
        } catch where !Task.isCancelled && started == request {
            loadIssue = (error as? StudioAPIError)?.status == 404
                ? "Update the Studio host to use Spool maker."
                : error.localizedDescription
        } catch {}
    }

    private func share(_ resource: String, fallback: String, from source: UUID) async {
        guard !transferring, request.online, source == studio.connectionID else { return }
        transferring = true
        shareIssue = nil
        defer { transferring = false }
        do {
            file = try await studio.download(resource, fallback: fallback)
        } catch where !Task.isCancelled && source == studio.connectionID {
            shareIssue = error.localizedDescription
        } catch {}
    }
}

private struct PhoneReusableSpoolProject: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let design: ReusableSpoolDesign
    let connection: UUID
    @State private var printer = PrinterModel.p2s
    @State private var filament = 0
    @State private var busy = false
    @State private var issue: String?
    @State private var file: URL?

    private enum PrinterModel: String, CaseIterable {
        case p1s = "P1S"
        case p2s = "P2S"
    }

    private var filaments: [StudioRecord] {
        studio.records("filaments").filter { $0.recordID != nil && !$0.flag("pending") && $0.fields["diameter_mm"]?.number == 1.75 }
    }

    private var canPrepare: Bool {
        studio.connectionID == connection && studio.online && !studio.opening && !busy &&
            (filament == 0 || filaments.contains { $0.recordID == filament })
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Printer model", selection: $printer) {
                        ForEach(PrinterModel.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    Picker("Filament", selection: $filament) {
                        Text("Generic PLA").tag(0)
                        ForEach(filaments) { row in
                            if let id = row.recordID {
                                Text([row.title, row.text("material")].filter { !$0.isEmpty }.joined(separator: " · ")).tag(id)
                            }
                        }
                    }
                } footer: {
                    Text("Two plates, one spool half per plate. Both print with the flat flange down.")
                }
                .disabled(busy)
                Section {
                    Button(busy ? "Preparing 3MF…" : "Share 3MF", systemImage: "square.and.arrow.up") {
                        Task { await prepare() }
                    }
                    .disabled(!canPrepare)
                    if filament != 0, !filaments.contains(where: { $0.recordID == filament }) {
                        PhoneProblem(message: "The selected filament changed. Choose a saved filament to prepare these plates.")
                    }
                    if let issue { PhoneProblem(message: issue) }
                }
            }
            .navigationTitle("Prepare \(design.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }.disabled(busy)
                }
            }
            .interactiveDismissDisabled(busy)
            .modifier(PhoneShare(url: $file))
        }
    }

    private func prepare() async {
        guard canPrepare else { return }
        busy = true
        issue = nil
        defer { busy = false }
        let recipe: StudioFields = ["style": .string(design.id), "standard_machine": .string(printer.rawValue),
                                    "filament_id": .int(filament)]
        do {
            file = try await studio.download("exports/reusable-spool", body: recipe, fallback: design.filename + ".3mf")
        } catch where !Task.isCancelled && studio.connectionID == connection {
            issue = error.localizedDescription
        } catch {}
    }
}
