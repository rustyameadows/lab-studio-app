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
        rows.filter { row in
            (category.isEmpty || row.text("category") == category) && (query.isEmpty ||
             [row.title, row.text("category"), row.text("specification"), row.text("material"), row.text("kit"), row.text("location"), row.text("printer"), row.text("notes")]
                .joined(separator: " ").localizedStandardContains(query))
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
    @State private var busy = false
    @State private var issue: String?
    @State private var share: URL?

    private var filaments: [StudioRecord] {
        studio.records("filaments").filter { row in
            let diameter = row.fields["diameter_mm"]?.number
            return row.recordID != nil && (diameter == nil || diameter == 1.75)
        }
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
                Button("Choose STL from Files", systemImage: "doc.badge.plus") { importing = true }
                    .disabled(filamentID == 0 || busy || !studio.online)
                if busy { ProgressView("Preparing 3MF") }
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle("Prepare model")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $share))
            .fileImporter(isPresented: $importing, allowedContentTypes: [UTType(filenameExtension: "stl") ?? .data]) { selection in
                switch selection {
                case .success(let url): prepare(url)
                case .failure(let error): issue = error.localizedDescription
                }
            }
        }
    }

    private func prepare(_ url: URL) {
        guard let profileID = profile.recordID, let revision = profile.version, filamentID != 0 else { return }
        let selected = filamentID
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do {
                let data = try await Self.readModel(url)
                let fields: StudioFields = ["stl_base64": .string(data.base64EncodedString()), "print_profile_id": .int(profileID),
                                            "print_profile_version": .int(revision), "filament_id": .int(selected),
                                            "name": .string(url.deletingPathExtension().lastPathComponent)]
                share = try await studio.download("exports/model", body: fields, fallback: "prepared-model.3mf")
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
    @State private var presets: [String: StudioValue] = [:]
    @State private var issue: String?
    @State private var saving = false

    init(section: PhoneInventorySection, record: StudioRecord? = nil) {
        self.section = section
        self.record = record
        let initial: StudioFields = section == .parts ? [:] : ["category": .string("Slicer")]
        let profile = record?.fields["print_profile"]?.object
        _fields = State(initialValue: record?.fields ?? initial)
        _count = State(initialValue: record?.fields["quantity"]?.int.map(String.init) ?? "")
        _hasProfile = State(initialValue: profile != nil)
        _profile = State(initialValue: profile ?? ["machine": .string("P1S"), "supports": .string("preset"), "plate": .string("Textured PEI Plate")])
        _height = State(initialValue: profile?["layer_height"]?.number.map { $0.formatted(.number.grouping(.never)) } ?? "")
    }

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
                        Toggle("Include a print profile", isOn: $hasProfile)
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
            .task {
                if section == .preferences, studio.online, let api = studio.api,
                   let available: StudioFields = try? await api.read("process-presets") { presets = available["machines"]?.object ?? [:] }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save).disabled(saving || (fields["name"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }

    private var printSettings: some View {
        Section("Print profile") {
            Picker("Printer model", selection: profileField("machine")) {
                Text("P1S").tag("P1S"); Text("P2S").tag("P2S")
            }
            TextField("Process preset", text: profileField("preset"))
            if let options = presets[profile["machine"]?.string ?? ""]?.array?.compactMap(\.string), !options.isEmpty {
                Menu("Choose installed preset") {
                    ForEach(options, id: \.self) { value in Button(value) { profile["preset"] = .string(value) } }
                }
            }
            Picker("Build plate", selection: profileField("plate")) {
                ForEach(["Textured PEI Plate", "High Temp Plate", "Cool Plate", "Engineering Plate", "Cool Plate SuperTack"], id: \.self) { Text($0).tag($0) }
            }
            TextField("Layer height (mm)", text: $height, prompt: Text("Use preset")).keyboardType(.decimalPad)
            Picker("Supports", selection: profileField("supports")) {
                Text("Use preset").tag("preset"); Text("Off").tag("off"); Text("Normal").tag("normal"); Text("Tree").tag("tree")
            }
        }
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
            let preset = profile["preset"]?.string ?? ""
            guard !preset.isEmpty, preset.count <= 120, !preset.contains("/"), !preset.contains("\\") else {
                issue = "Choose or enter the process preset name."; return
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
