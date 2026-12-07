import SwiftUI
import UIKit

nonisolated struct PhoneDesignPart: Decodable, Hashable, Sendable {
    let name: String
    let color: String?
}

nonisolated struct PhoneDesignObject: Decodable, Hashable, Identifiable, Sendable {
    let key: String
    let name: String
    let group: String
    let width: Double
    let height: Double
    let parts: [PhoneDesignPart]?
    let source: Int?
    let hasPortrait: Bool
    var id: String { key }

    private enum CodingKeys: String, CodingKey {
        case key, name, group, width, height, parts, source, portrait
    }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        key = try fields.decode(String.self, forKey: .key)
        name = try fields.decode(String.self, forKey: .name)
        group = try fields.decode(String.self, forKey: .group)
        width = try fields.decode(Double.self, forKey: .width)
        height = try fields.decode(Double.self, forKey: .height)
        parts = try fields.decodeIfPresent([PhoneDesignPart].self, forKey: .parts)
        source = try fields.decodeIfPresent(Int.self, forKey: .source)
        // The listing uses SQLite's integer flag. An import can return a Boolean.
        hasPortrait = (try? fields.decode(Bool.self, forKey: .portrait))
            ?? ((try? fields.decode(Int.self, forKey: .portrait)) == 1)
    }
}

nonisolated struct PhoneDesignCatalog: Decodable, Sendable {
    let objects: [PhoneDesignObject]
    let designs: [StudioRecord]
    let sources: [PhoneObjectSource]?
    let archivedObjects: [PhoneDesignObject]?

    private enum CodingKeys: String, CodingKey {
        case objects, designs, sources
        case archivedObjects = "archived_objects"
    }
}

nonisolated struct PhoneObjectSource: Decodable, Identifiable, Sendable {
    let id: Int
    let repo: String
    let revision: String
    let count: Int

    var title: String {
        repo == "rustyameadows/lab-studio-object-library" ? "LAB starter library" : repo
    }
}

struct PhoneDesign: View {
    @Environment(PhoneStudio.self) private var studio
    var objectsOnly = false
    var pattern: PhoneDesignPatternSelection? = nil
    @State private var catalog: PhoneDesignCatalog?
    @State private var catalogConnection: UUID?
    @State private var catalogLoad: UUID?
    @State private var issue: String?
    @State private var status: String?
    @State private var retry = 0
    @State private var selectedSource: Int?
    @State private var operation: SourceOperation?
    @State private var connecting = false
    @State private var repository = ""
    @State private var disconnecting: PhoneObjectSource?
    @State private var previewing: SavedPreview?
    @State private var imported: ImportedObject?

    private struct Request: Equatable {
        let connection: UUID
        let online: Bool
        let retry: Int
    }

    private enum SourceChange: Equatable {
        case connect(String)
        case refresh(Int)
        case disconnect(Int)
    }

    private struct SourceOperation: Equatable {
        let change: SourceChange
        let request: Request
    }

    private struct ImportedObject: Hashable {
        let object: PhoneDesignObject
        let connection: UUID
    }

    private struct SavedPreview: Identifiable {
        let record: StudioRecord
        let connection: UUID
        var id: String { record.id }
    }

    private var browsingForms: Bool { objectsOnly || pattern != nil }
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
        .navigationTitle(browsingForms ? "Object Library" : "Design")
        .background(PhoneColor.paper.ignoresSafeArea())
        .task(id: request) { [request] in await load(request) }
        .task(id: operation) {
            if let operation { await updateSource(operation) }
        }
        .navigationDestination(item: $imported) { item in
            PhoneDesignEditor(start: .object(item.object, pattern: pattern), source: item.connection) { retry += 1 }
        }
        .sheet(item: $previewing) { item in
            PhoneSavedDesignPreview(record: item.record, connection: item.connection) { retry += 1 }
        }
        .alert("Connect object library", isPresented: $connecting) {
            TextField("owner/repository", text: $repository)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) { }
            Button("Connect") { changeSource(.connect(repository.trimmingCharacters(in: .whitespacesAndNewlines))) }
                .disabled(repository.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("Enter a public GitHub URL or owner/repository. The Studio loads STL and 3MF models from its default branch.")
        }
        .confirmationDialog("Disconnect library?", isPresented: Binding(
            get: { disconnecting != nil }, set: { if !$0 { disconnecting = nil } }),
            titleVisibility: .visible, presenting: disconnecting) { source in
            Button("Disconnect", role: .destructive) { changeSource(.disconnect(source.id)) }
            Button("Cancel", role: .cancel) { }
        } message: { source in
            Text("Remove \(source.title) from this Studio? Saved designs keep their models.")
        }
    }

    private func library(_ catalog: PhoneDesignCatalog) -> some View {
        List {
            if !request.online { PhoneTag(title: "Offline", icon: "wifi.slash") }
            if let issue { PhoneProblem(message: issue) }
            if let status { Text(status).font(.subheadline).foregroundStyle(.secondary) }
            if browsingForms {
                if let pattern {
                    Section {
                        Text(pattern.fields["name"]?.string ?? "Pattern").font(.headline)
                    } footer: {
                        Text("Choose a reference form to apply this pattern.")
                    }
                }
                referenceForms(catalog)
            } else {
                Section {
                    NavigationLink { PhoneDesign(objectsOnly: true) } label: {
                        Label("Object Library", systemImage: "cube.transparent")
                    }
                }
                Section("Saved designs") {
                    if catalog.designs.isEmpty {
                        Text("Save a design to see it here.").foregroundStyle(.secondary)
                    }
                    ForEach(catalog.designs) { design in
                        if let id = design.recordID {
                            savedDesign(design, id: id, catalog: catalog)
                        }
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
        .refreshable { await load(request) }
    }

    @ViewBuilder
    private func referenceForms(_ catalog: PhoneDesignCatalog) -> some View {
        let connection = request.connection
        let source = catalog.sources?.first { $0.id == selectedSource }
        let groups = Dictionary(grouping: catalog.objects.filter { $0.source == source?.id }, by: \.group)
        Section("Reference forms") {
            if let sources = catalog.sources {
                Picker("Library source", selection: $selectedSource) {
                    Text("This studio").tag(Int?.none)
                    ForEach(sources) { Text($0.title).tag(Optional($0.id)) }
                }
                .disabled(operation != nil)
                Button("Connect library", systemImage: "link.badge.plus") {
                    repository = ""
                    connecting = true
                }
                .disabled(!request.online || operation != nil)
            }
            if let source {
                Button(source.revision.isEmpty ? "Load library" : "Refresh library", systemImage: "arrow.clockwise") {
                    changeSource(.refresh(source.id))
                }
                .disabled(!request.online || operation != nil)
                Button("Disconnect library", systemImage: "link.badge.minus") { disconnecting = source }
                    .disabled(!request.online || operation != nil)
            } else {
                PhoneDesignImportButton(connection: connection) { object in
                    imported = ImportedObject(object: object, connection: connection)
                    retry += 1
                }
                .disabled(!request.online || operation != nil)
            }
            if operation != nil { ProgressView("Updating library…") }
        }
        if let source, groups.isEmpty {
            Text(source.revision.isEmpty ? "Load this library to browse its models." : "This library has no models.")
                .foregroundStyle(.secondary)
        }
        ForEach(groups.keys.sorted(by: { $0.localizedStandardCompare($1) == .orderedAscending }), id: \.self) { group in
            Section(group) {
                // The same blob may be published at multiple paths, with different display names.
                ForEach(Array((groups[group] ?? []).enumerated()), id: \.offset) { _, object in
                    NavigationLink {
                        PhoneDesignEditor(start: .object(object, pattern: pattern), source: connection) { retry += 1 }
                    } label: {
                        HStack(spacing: 12) {
                            PhoneObjectPortrait(object: object, connection: request.connection)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(object.name)
                                Text(objectDetails(object)).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .disabled(!request.online)
                }
            }
        }
    }

    private func savedDesign(_ record: StudioRecord, id: Int, catalog: PhoneDesignCatalog) -> some View {
        let connection = request.connection
        let model = catalog.objects.first { $0.source == nil && $0.key == record.text("form") }
            ?? catalog.objects.first { $0.key == record.text("form") }
            ?? catalog.archivedObjects?.first { $0.key == record.text("form") }
        return HStack(spacing: 12) {
            PhoneObjectPortrait(object: model, connection: request.connection)
            NavigationLink {
                PhoneDesignEditor(start: .saved(id), source: connection) { retry += 1 }
            } label: {
                Text(record.title)
            }
            .disabled(!request.online)
            Button("3D preview", systemImage: "view.3d") {
                previewing = SavedPreview(record: record, connection: connection)
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.bordered)
            .disabled(!request.online)
            .accessibilityLabel("3D preview of \(record.title)")
        }
    }

    private func objectDetails(_ object: PhoneDesignObject) -> String {
        let width = object.width.formatted(.number.precision(.fractionLength(0...1)))
        let height = object.height.formatted(.number.precision(.fractionLength(0...1)))
        let size = "\(width) × \(height) mm"
        guard let count = object.parts?.count, count > 1 else { return size }
        return "\(size) · \(count) parts"
    }

    private func load(_ request: Request, select sourceID: Int? = nil) async {
        guard request.online, self.request == request, let api = studio.api else { return }
        let load = UUID()
        catalogLoad = load
        issue = nil
        do {
            let result: PhoneDesignCatalog = try await api.read("design")
            guard self.request == request, catalogLoad == load, !Task.isCancelled else { return }
            let source = sourceID ?? (catalogConnection == request.connection ? selectedSource : nil)
            selectedSource = result.sources?.first { $0.id == source }?.id
            catalog = result
            catalogConnection = request.connection
        } catch {
            guard self.request == request, catalogLoad == load, !Task.isCancelled else { return }
            issue = (error as? StudioAPIError)?.status == 404
                ? "Update your Studio host to use Design on iPhone."
                : error.localizedDescription
        }
    }

    private func changeSource(_ change: SourceChange) {
        guard request.online, operation == nil else { return }
        status = nil
        issue = nil
        operation = SourceOperation(change: change, request: request)
    }

    private func updateSource(_ operation: SourceOperation) async {
        defer { if self.operation == operation { self.operation = nil } }
        guard request == operation.request, let api = studio.api?.pinned(to: studio.studioID) else { return }
        do {
            let response: StudioFields
            switch operation.change {
            case .connect(let repository):
                response = try await api.write("design/sources", method: "POST", body: ["repository": repository], timeout: 110)
            case .refresh(let id):
                let reply = try await api.transfer("design/sources/\(id)/refresh", method: "POST", timeout: 110)
                response = try JSONDecoder().decode(StudioFields.self, from: reply.data)
            case .disconnect(let id):
                let reply = try await api.transfer("design/sources/\(id)", method: "DELETE")
                response = try JSONDecoder().decode(StudioFields.self, from: reply.data)
            }
            guard request == operation.request, !Task.isCancelled else { return }
            await load(operation.request, select: response["id"]?.int)
            guard request == operation.request, !Task.isCancelled else { return }
            if response["changed"]?.bool == false { status = "Library is up to date." }
        } catch {
            guard request == operation.request, !Task.isCancelled else { return }
            issue = error.localizedDescription
        }
    }
}

private struct PhoneObjectPortrait: View {
    @Environment(PhoneStudio.self) private var studio
    let object: PhoneDesignObject?
    let connection: UUID
    @State private var received: (String, UUID, UIImage)?

    private var bundled: UIImage? {
        guard let object, !object.hasPortrait,
              let url = Bundle.main.url(forResource: "design-\(object.key)", withExtension: "png") else { return nil }
        return UIImage(contentsOfFile: url.path)
    }

    var body: some View {
        Group {
            if let received, received.0 == object?.key, received.1 == connection {
                Image(uiImage: received.2).resizable().scaledToFit().padding(4)
            } else if let bundled {
                Image(uiImage: bundled).resizable().scaledToFit().padding(4)
            } else {
                Image(systemName: "cube").foregroundStyle(.secondary)
            }
        }
        .frame(width: 48, height: 48)
        .background(PhoneColor.selection, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityHidden(true)
        .task(id: PortraitRequest(key: object?.key, connection: connection, online: studio.online)) { await load() }
    }

    private struct PortraitRequest: Equatable {
        let key: String?
        let connection: UUID
        let online: Bool
    }

    private func load() async {
        guard let object, object.hasPortrait, studio.connectionID == connection, studio.online, let api = studio.api,
              !object.key.isEmpty,
              object.key.utf8.allSatisfy({ $0 == 45 || (48...57).contains($0) || (97...122).contains($0) }) else { return }
        do {
            let reply = try await api.transfer("design/objects/\(object.key)/portrait")
            guard !Task.isCancelled, studio.connectionID == connection, reply.response.mimeType == "image/png",
                  reply.data.count <= 2 * 1024 * 1024, let image = UIImage(data: reply.data) else { return }
            received = (object.key, connection, image)
        } catch {
            // A portrait is optional. The form remains available if it cannot load.
        }
    }
}

private struct PhoneSavedDesignPreview: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let record: StudioRecord
    let connection: UUID
    let saved: () -> Void
    @State private var preview: Data?
    @State private var issue: String?
    @State private var revision = 0

    private struct Request: Equatable {
        let online: Bool
        let revision: Int
    }

    private var current: Bool { studio.connectionID == connection && studio.online && !studio.opening }
    private var colors: [Int: String] {
        Dictionary(studio.records("filaments").compactMap { row in
            row.recordID.map { ($0, row.text("color")) }
        }, uniquingKeysWith: { first, _ in first })
    }

    var body: some View {
        NavigationStack {
            Group {
                if !current {
                    ContentUnavailableView("Design is offline", systemImage: "wifi.slash")
                } else if let preview {
                    StudioDesignPreview(data: preview, filamentColors: colors, freeOrbit: true)
                        .background(PhoneColor.panel)
                } else if let issue {
                    ContentUnavailableView("Model preview unavailable", systemImage: "cube", description: Text(issue))
                } else {
                    ProgressView("Rendering design")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(PhoneColor.paper.ignoresSafeArea())
            .navigationTitle(record.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } }
                if let id = record.recordID, current {
                    ToolbarItem(placement: .primaryAction) {
                        NavigationLink("Edit") {
                            PhoneDesignEditor(start: .saved(id), source: connection) {
                                preview = nil
                                revision += 1
                                saved()
                            }
                        }
                    }
                }
            }
            .task(id: Request(online: current, revision: revision)) { await load() }
        }
    }

    private func load() async {
        guard current, let id = record.recordID, let api = studio.api?.pinned(to: studio.studioID) else { return }
        issue = nil
        do {
            var design: StudioFields = try await api.read("design/documents/\(id)")
            design.removeValue(forKey: "id")
            design.removeValue(forKey: "revision")
            try Task.checkCancellation()
            guard current else { return }
            let data = try await api.downloadBinary("design/preview", body: design, timeout: 75, maximumBytes: 64 * 1024 * 1024)
            guard !Task.isCancelled, current else { return }
            preview = data
        } catch {
            guard !Task.isCancelled, current else { return }
            issue = error.localizedDescription
        }
    }
}
