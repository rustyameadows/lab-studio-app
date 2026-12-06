import SwiftUI
import UniformTypeIdentifiers

enum PhoneInventorySection: String {
    case parts, preferences
    var title: String { self == .parts ? "Parts library" : "Print preferences" }
    var singular: String { self == .parts ? "part" : "preference" }
    var icon: String { self == .parts ? "shippingbox" : "slider.horizontal.3" }
}

struct PhoneInventory: View {
    @Environment(PhoneStudio.self) private var studio
    let section: PhoneInventorySection
    @State private var query = ""
    @State private var category = ""
    @State private var adding = false

    private var rows: [StudioRecord] { studio.records(section.rawValue) }
    private var visible: [StudioRecord] {
        if section == .parts {
            let search = StudioPartSearch(query)
            return rows.filter { row in
                (category.isEmpty || row.text("category") == category) && search.matches(row)
            }
        }
        return rows.filter { row in
            query.isEmpty || [row.title, row.text("category"), row.text("specification"), row.text("material"),
                              row.text("kit"), row.text("location"), row.text("printer"), row.text("notes")]
                .joined(separator: " ").localizedStandardContains(query)
        }
    }
    private var byCategory: [String: [StudioRecord]] { Dictionary(grouping: visible) { $0.text("category", fallback: "Other") } }

    var body: some View {
        List {
            if visible.isEmpty {
                ContentUnavailableView("No \(section.singular)s", systemImage: section.icon,
                                       description: Text(rows.isEmpty ? "Add \(section == .parts ? "a component" : "a print note or profile") to your studio." : "Try changing your search or category."))
                    .listRowBackground(Color.clear)
            }
            ForEach(byCategory.keys.sorted(), id: \.self) { name in
                Section(name) {
                    ForEach(byCategory[name] ?? []) { row in
                        NavigationLink { PhoneInventoryDetail(section: section, initial: row) } label: { label(for: row) }
                    }
                }
            }
        }
        .scrollContentBackground(.hidden).background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle(section.title).navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: section == .parts ? "Search parts, sizes and kits" : "Search preferences")
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if section == .parts {
                    Menu("Filter parts", systemImage: "line.3.horizontal.decrease") {
                        Picker("Category", selection: $category) {
                            Text("All categories").tag("")
                            ForEach(Array(Set(rows.map { $0.text("category") }).subtracting([""])).sorted(), id: \.self) { Text($0).tag($0) }
                        }
                    }
                }
                Button("Add \(section.singular)", systemImage: "plus") { adding = true }.labelStyle(.iconOnly)
            }
        }
        .sheet(isPresented: $adding) { PhoneInventoryEditor(section: section) }
        .refreshable { await studio.refresh(force: true) }
    }

    private func label(for row: StudioRecord) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(row.title).font(.headline)
                let profile = row.fields["print_profile"]?.object
                let scope = section == .parts ? [row.text("specification"), row.text("kit")] :
                    [profile?["machine"]?.string ?? row.text("printer"), profile?["preset"]?.string ?? row.text("material")]
                Text(scope.filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
            if section == .parts {
                let count = row.fields["quantity"]?.int
                Text(count?.formatted() ?? "Uncounted").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
        }.padding(.vertical, 3)
    }
}

private struct PhoneInventoryDetail: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let section: PhoneInventorySection
    let initial: StudioRecord
    @State private var editing = false
    @State private var removing = false
    @State private var preparing = false
    @State private var issue: String?

    private var row: StudioRecord { studio.records(section.rawValue).first { $0.id == initial.id } ?? initial }
    private var profile: StudioFields? { row.fields["print_profile"]?.object }

    var body: some View {
        List {
            Section { PhoneHeading(title: row.title, detail: row.text("category")).padding(.vertical, 8) }
            if section == .parts {
                Section("Stock") {
                    field("Specification", "specification")
                    field("Material", "material")
                    field("Kit", "kit")
                    field("Storage", "location")
                    LabeledContent("Quantity", value: row.fields["quantity"]?.int?.formatted() ?? "Uncounted")
                }
            } else if let profile {
                Section("Print profile") {
                    LabeledContent("Model", value: profile["machine"]?.string ?? "")
                    LabeledContent("Preset", value: profile["preset"]?.string ?? "")
                    LabeledContent("Plate", value: profile["plate"]?.string ?? "")
                    LabeledContent("Supports", value: profile["supports"]?.string?.capitalized ?? "")
                    if let height = profile["layer_height"]?.number { LabeledContent("Layer height", value: height.formatted() + " mm") }
                    Button("Prepare an STL", systemImage: "doc.badge.plus") { preparing = true }.disabled(!studio.online)
                }
            } else {
                Section("Scope") {
                    LabeledContent("Printer", value: row.text("printer").isEmpty ? "Any printer" : row.text("printer"))
                    LabeledContent("Material", value: row.text("material").isEmpty ? "Any material" : row.text("material"))
                }
            }
            if !row.text("notes").isEmpty { Section("Notes") { Text(row.text("notes")).textSelection(.enabled) } }
            if let issue { PhoneProblem(message: issue) }
        }
        .scrollContentBackground(.hidden).background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle(section.singular.capitalized).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Actions", systemImage: "ellipsis.circle") {
                    Button("Edit", systemImage: "pencil") { editing = true }
                    Button("Delete", systemImage: "trash", role: .destructive) { removing = true }
                }.disabled(row.flag("pending"))
            }
        }
        .sheet(isPresented: $editing) { PhoneInventoryEditor(section: section, record: row) }
        .sheet(isPresented: $preparing) { PhoneModelPreparation(profile: row) }
        .confirmationDialog("Delete \(row.title)?", isPresented: $removing, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                Task {
                    do { try await studio.save(collection: section.rawValue, record: row, fields: nil, deleting: true); dismiss() }
                    catch { issue = error.localizedDescription }
                }
            }
        }
    }

    @ViewBuilder private func field(_ title: String, _ key: String) -> some View {
        if !row.text(key).isEmpty { LabeledContent(title, value: row.text(key)) }
    }
}

private struct PhoneModelPreparation: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let profile: StudioRecord
    @State private var filamentID = 0
    @State private var importing = false
    @State private var model: URL?
    @State private var busy = false
    @State private var issue: String?
    @State private var share: URL?
    @State private var launchSource: UUID?
    @State private var openedIn: String?

    private var filaments: [StudioRecord] {
        studio.records("filaments").filter { row in
            let diameter = row.fields["diameter_mm"]?.number
            return row.recordID != nil && (diameter == nil || diameter == 1.75)
        }
    }
    private var canPrepare: Bool {
        studio.online && !studio.opening && !busy && filaments.contains { $0.recordID == filamentID }
    }

    var body: some View {
        NavigationStack {
            Form {
                LabeledContent("Print profile", value: profile.title)
                Picker("Filament", selection: $filamentID) {
                    Text("Choose filament").tag(0)
                    ForEach(filaments) { Text($0.title).tag($0.recordID ?? 0) }
                }
                if filaments.isEmpty { Text("Add a compatible 1.75 mm filament first.").foregroundStyle(.secondary) }
                Button(model?.lastPathComponent ?? "Choose STL from Files", systemImage: "doc.badge.plus") { importing = true }
                    .disabled(busy)
                if let model {
                    Button("Share 3MF", systemImage: "square.and.arrow.up") { prepare(model) }
                        .disabled(!canPrepare)
                    if studio.hostSlicerName != nil {
                        Button("Open in slicer on Studio host", systemImage: "arrow.up.right.square") {
                            launchSource = studio.connectionID
                        }
                        .disabled(!canPrepare)
                    }
                }
                if busy { ProgressView("Preparing 3MF") }
                if let issue { PhoneProblem(message: issue) }
                if let openedIn { Text("Sent to \(openedIn) on the Studio host.").foregroundStyle(.secondary) }
            }
            .navigationTitle("Prepare model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $share))
            .confirmationDialog("Open on Studio host?", isPresented: Binding(
                get: { launchSource != nil }, set: { if !$0 { launchSource = nil } }
            ), titleVisibility: .visible, presenting: launchSource) { source in
                Button("Open in slicer") {
                    if let model { prepare(model, onHost: source) }
                }
            } message: { _ in
                Text("This opens the prepared project in the slicer on your Studio host.")
            }
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "stl") ?? .data]) { selection in
                switch selection {
                case .success(let url):
                    model = url
                    openedIn = nil
                    issue = nil
                case .failure(let error): issue = error.localizedDescription
                }
            }
        }
    }

    private func prepare(_ url: URL, onHost hostSource: UUID? = nil) {
        let source = hostSource ?? studio.connectionID
        guard canPrepare, source == studio.connectionID, let origin = studio.api?.origin,
              let profileID = profile.recordID, let revision = profile.version else { return }
        let selected = filamentID
        busy = true
        issue = nil
        openedIn = nil
        Task {
            defer { busy = false }
            do {
                let data = try await Self.readModel(url)
                guard source == studio.connectionID, origin == studio.api?.origin, !studio.opening else {
                    throw StudioConnectionIssue.changedStudio
                }
                let fields: StudioFields = ["stl_base64": .string(data.base64EncodedString()), "print_profile_id": .int(profileID),
                                            "print_profile_version": .int(revision), "filament_id": .int(selected),
                                            "name": .string(url.deletingPathExtension().lastPathComponent)]
                if hostSource != nil {
                    openedIn = try await studio.openInHostSlicer(.model, fields: fields, connectionID: source)
                } else {
                    share = try await studio.download("exports/model", body: fields, fallback: "prepared-model.3mf")
                }
            } catch { issue = error.localizedDescription }
        }
    }

    @concurrent private nonisolated static func readModel(_ url: URL) async throws -> Data {
        let granted = url.startAccessingSecurityScopedResource()
        defer { if granted { url.stopAccessingSecurityScopedResource() } }
        let maximum = 16 * 1024 * 1024
        guard url.pathExtension.lowercased() == "stl", let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              (1...maximum).contains(size) else { throw StudioAPIError.http(400, "Choose an STL up to 16 MB.") }
        let data = try Data(contentsOf: url, options: .mappedIfSafe)
        guard (1...maximum).contains(data.count) else { throw StudioAPIError.http(400, "Choose an STL up to 16 MB.") }
        return data
    }
}

private struct PhoneInventoryEditor: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let section: PhoneInventorySection
    let record: StudioRecord?
    @State private var fields: StudioFields
    @State private var count: String
    @State private var hasProfile: Bool
    @State private var profile: StudioFields
    @State private var height: String
    @State private var presets = PresetAvailability.loading
    @State private var presetAttempt = 0
    @State private var issue: String?
    @State private var saving = false

    private enum PresetAvailability {
        case loading, offline, failed
        case available(StudioProcessPresets, connection: UUID)
    }

    private struct PresetRequest: Equatable {
        let enabled: Bool
        let online: Bool
        let connection: UUID
        let attempt: Int
    }

    init(section: PhoneInventorySection, record: StudioRecord? = nil) {
        self.section = section
        self.record = record
        let initial: StudioFields = section == .parts ? [:] : ["category": .string("Slicer")]
        let profile = record?.fields["print_profile"]?.object
        _fields = State(initialValue: record?.fields ?? initial)
        _count = State(initialValue: record?.fields["quantity"]?.int.map(String.init) ?? "")
        _hasProfile = State(initialValue: profile != nil)
        _profile = State(initialValue: profile ?? ["supports": .string("preset")])
        _height = State(initialValue: profile?["layer_height"]?.number.map { $0.formatted(.number.grouping(.never)) } ?? "")
    }

    private var savedProfile: StudioFields? { record?.fields["print_profile"]?.object }
    private var printerModel: String { profile["machine"]?.string ?? StudioProcessPresets.defaultModel }
    private var presetRequest: PresetRequest {
        PresetRequest(enabled: section == .preferences && hasProfile, online: studio.online,
                      connection: studio.connectionID, attempt: presetAttempt)
    }
    private var catalog: StudioProcessPresets? {
        guard studio.online, case .available(let catalog, let connection) = presets,
              connection == studio.connectionID else { return nil }
        return catalog
    }
    private var canSaveProfile: Bool { StudioProcessPresets.canSave(profile, saved: savedProfile, installed: catalog) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: field("name"))
                    if section == .parts {
                        TextField("Part type", text: field("category"), prompt: Text("Fasteners, bearings…"))
                        TextField("Specification", text: field("specification"), prompt: Text("M3 × 8 mm"))
                        TextField("Material", text: field("material"))
                        TextField("Kit", text: field("kit"))
                        TextField("Storage location", text: field("location"))
                        TextField("Quantity", text: $count, prompt: Text("Leave blank if uncounted")).keyboardType(.numberPad)
                    } else {
                        Toggle("Include a print profile", isOn: Binding(get: { hasProfile }, set: setProfileEnabled))
                        TextField("Material scope", text: field("material"), prompt: Text("Any material"))
                        if !hasProfile {
                            Picker("Category", selection: field("category")) {
                                ForEach(["Slicer", "Supports", "Material", "Other"], id: \.self) { Text($0).tag($0) }
                            }
                            TextField("Printer scope", text: field("printer"), prompt: Text("Any printer"))
                        }
                    }
                }
                if section == .preferences && hasProfile { printSettings }
                Section("Notes") { TextField("Notes", text: field("notes"), axis: .vertical).lineLimit(2...6) }
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle(record == nil ? "Add \(section.singular)" : "Edit \(section.singular)")
            .navigationBarTitleDisplayMode(.inline)
            .task(id: presetRequest) { [presetRequest] in await loadPresets(presetRequest) }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save)
                        .disabled(saving || (fields["name"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                  || (section == .preferences && hasProfile && !canSaveProfile))
                }
            }
        }
    }

    private var printSettings: some View {
        Section("Print profile") {
            Picker("Printer model", selection: Binding(get: { printerModel }, set: changePrinterModel)) {
                ForEach(StudioProcessPresets.printerModels, id: \.self) { Text($0).tag($0) }
            }
            presetPicker("Bambu Studio process · 0.4 mm nozzle", field: "preset", choices: catalog?.processes(for: printerModel) ?? [])
            presetPicker("Build plate", field: "plate", choices: catalog?.plates ?? [])
            TextField("Layer height (mm)", text: $height, prompt: Text("Use preset")).keyboardType(.decimalPad)
            Picker("Supports", selection: profileField("supports")) {
                Text("Use preset").tag("preset"); Text("Off").tag("off"); Text("Normal").tag("normal"); Text("Tree").tag("tree")
            }
            presetFeedback
        }
    }

    @ViewBuilder private func presetPicker(_ title: LocalizedStringKey, field key: String, choices: [String]) -> some View {
        let selected = profile[key]?.string ?? ""
        if choices.isEmpty {
            LabeledContent { Text(selected.isEmpty ? "Unavailable" : selected) } label: { Text(title) }
        } else {
            Picker(title, selection: profileField(key)) {
                if !choices.contains(selected) {
                    Text(selected.isEmpty ? "Choose an option" : "\(selected) (unavailable)").tag(selected)
                }
                ForEach(choices, id: \.self) { Text($0).tag($0) }
            }
        }
    }

    @ViewBuilder private var presetFeedback: some View {
        switch presets {
        case .loading:
            ProgressView("Checking installed Bambu Studio presets")
        case .offline:
            Text("Reconnect to check installed processes and build plates.").foregroundStyle(.secondary)
        case .failed:
            PhoneProblem(message: "Lab Studio could not load the host’s installed Bambu Studio presets.")
            Button("Retry") { presetAttempt += 1 }
        case .available:
            if let catalog, catalog.processes(for: printerModel).isEmpty {
                Text("No Bambu Studio process presets for \(printerModel) are installed on the host.").foregroundStyle(.secondary)
            } else if let catalog, catalog.plates.isEmpty {
                Text("The Studio host did not supply a build plate list.").foregroundStyle(.secondary)
            }
        }
    }

    private func setProfileEnabled(_ enabled: Bool) {
        if enabled, profile["machine"] == nil {
            let model = StudioProcessPresets.preferredModel(scope: fields["printer"]?.string ?? "", printers: studio.records("devices"))
            changePrinterModel(model)
        }
        hasProfile = enabled
    }

    private func changePrinterModel(_ model: String) {
        profile = StudioProcessPresets.selectingModel(model, in: profile, saved: savedProfile, installed: catalog)
    }

    private func loadPresets(_ request: PresetRequest) async {
        guard request.enabled else { return }
        guard request.online, let api = studio.api else { presets = .offline; return }
        presets = .loading
        do {
            let choices: StudioProcessPresets = try await api.read("process-presets")
            guard !Task.isCancelled, request == presetRequest else { return }
            presets = .available(choices, connection: request.connection)
            if profile["preset"] == nil { profile["preset"] = choices.preferredProcess(for: printerModel).map(StudioValue.string) }
            if profile["plate"] == nil { profile["plate"] = choices.preferredPlate.map(StudioValue.string) }
        } catch where !Task.isCancelled && request == presetRequest {
            presets = .failed
        } catch {}
    }

    private func field(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.string ?? "" }, set: { fields[key] = .string($0) })
    }
    private func profileField(_ key: String) -> Binding<String> {
        Binding(get: { profile[key]?.string ?? "" }, set: { profile[key] = .string($0) })
    }

    private func save() {
        var data = fields
        issue = nil
        if section == .parts {
            let input = count.trimmingCharacters(in: .whitespacesAndNewlines)
            if input.isEmpty { data["quantity"] = .null }
            else if let value = Int(input), (0...((1 << 53) - 1)).contains(value) { data["quantity"] = .int(value) }
            else { issue = "Enter a nonnegative whole quantity."; return }
        } else if hasProfile {
            guard canSaveProfile else {
                issue = "Choose an installed process and build plate."; return
            }
            var settings = profile
            if height.isEmpty { settings.removeValue(forKey: "layer_height") }
            else if let value = try? Double(height, format: .number), (0.05...0.32).contains(value) { settings["layer_height"] = .double(value) }
            else { issue = "Use a layer height between 0.05 and 0.32 mm."; return }
            data["category"] = .string("Slicer")
            data["printer"] = settings["machine"]
            data["print_profile"] = .object(settings)
        } else {
            if (data["notes"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                issue = "Enter the print preference notes."; return
            }
            data["print_profile"] = .null
        }
        saving = true
        Task {
            defer { saving = false }
            do { try await studio.save(collection: section.rawValue, record: record, fields: data); dismiss() }
            catch { issue = error.localizedDescription }
        }
    }
}
