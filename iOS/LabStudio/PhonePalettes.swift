import SwiftUI

struct PhonePalettes: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var query = ""
    @State private var adding = false
    private var rows: [StudioRecord] {
        studio.records("palettes").filter {
            query.isEmpty || [$0.title, $0.text("focus"), $0.text("notes")].joined(separator: " ").localizedStandardContains(query)
        }
    }

    var body: some View {
        let library = PhonePaletteMember.library(studio.records("filaments"))
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PhoneHeading(title: "Palettes", detail: "\(studio.records("palettes").count.formatted()) saved recipes")
                if rows.isEmpty {
                    ContentUnavailableView(query.isEmpty ? "Create a palette" : "No matching palettes", systemImage: "swatchpalette",
                                           description: Text(query.isEmpty ? "Combine library filaments in proportions you can print." : "Try another search."))
                }
                ForEach(rows) { record in
                    NavigationLink { PhonePaletteDetails(initial: record) } label: {
                        VStack(alignment: .leading, spacing: 11) {
                            PhonePaletteStrip(members: PhonePaletteMember.read(record, library: library))
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(record.title).font(.system(.title3, design: .rounded, weight: .semibold))
                                    Text(record.text("focus")).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Image(systemName: "arrow.up.right").font(.footnote.weight(.medium)).foregroundStyle(PhoneColor.accent)
                            }
                        }
                        .padding(12).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 20))
                    }.buttonStyle(.plain)
                }
            }.padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Palettes").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Search palettes")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("New palette", systemImage: "plus") { adding = true }.labelStyle(.iconOnly)
                    .disabled(studio.records("filaments").filter { $0.recordID != nil }.count < 2)
            }
        }
        .sheet(isPresented: $adding) { PhonePaletteEditor() }
        .refreshable { await studio.refresh(force: true) }
    }
}

private struct PhonePaletteMember: Identifiable, Equatable {
    var id = UUID()
    var spool: Int
    var parts = 1
    var role = ""
    var name = ""
    var color = "#8b938e"

    static func library(_ rows: [StudioRecord]) -> [Int: StudioRecord] {
        Dictionary(rows.compactMap { row in row.recordID.map { ($0, row) } }, uniquingKeysWith: { _, latest in latest })
    }

    static func read(_ record: StudioRecord?, library: [Int: StudioRecord] = [:]) -> [Self] {
        (record?.fields["members"]?.array ?? []).compactMap { value in
            guard let fields = value.object, let spool = fields["spool_id"]?.int else { return nil }
            let filament = library[spool]
            let name = filament?.title ?? fields["name"]?.string ?? ""
            let color = filament?.fields["color"]?.string ?? fields["color"]?.string ?? "#8b938e"
            return PhonePaletteMember(spool: spool, parts: max(1, fields["parts"]?.int ?? 1),
                                      role: fields["role"]?.string ?? "", name: name, color: color)
        }
    }
}

private struct PhonePaletteStrip: View {
    let members: [PhonePaletteMember]

    var body: some View {
        GeometryReader { geometry in
            let total = max(1, members.reduce(0) { $0 + $1.parts })
            HStack(spacing: 0) {
                ForEach(Array(members.enumerated()), id: \.offset) { _, member in
                    Rectangle().fill(PhoneColor.filament(member.color).gradient)
                        .frame(width: CGFloat(member.parts) / CGFloat(total) * geometry.size.width)
                        .accessibilityLabel("\(member.name), \(member.parts) parts")
                }
            }
        }
        .frame(height: 75)
        .background(PhoneColor.selection)
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

private struct PhonePaletteProcesses {
    let models: [String]
    let preferred: String

    init(_ presets: StudioProcessPresets?, printers: [StudioRecord]) {
        models = ["P2S", "P1S"].filter { presets?.processes(for: $0).isEmpty == false }
        preferred = models.first { model in
            printers.contains { $0.recordID != nil && $0.text("model") == model }
        } ?? models.first ?? ""
    }
}

private struct PhonePaletteDetails: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let initial: StudioRecord
    @State private var layout = "chip"
    @State private var machineSelection: (connection: UUID, value: String)?
    @State private var standardProcesses: (connection: UUID, value: PhonePaletteProcesses)?
    @State private var profile = PhonePrintProfileSelection()
    @State private var preparing = false
    @State private var editing = false
    @State private var removing = false
    @State private var issue: String?
    @State private var share: URL?
    @State private var launchSource: UUID?
    @State private var openedIn: String?
    private var currentRecord: StudioRecord? { studio.records("palettes").first { $0.id == initial.id } }
    private var record: StudioRecord { currentRecord ?? initial }
    private var library: [Int: StudioRecord] { PhonePaletteMember.library(studio.records("filaments")) }
    private var members: [PhonePaletteMember] { PhonePaletteMember.read(record, library: library) }
    private var partColors: [String] { members.map(\.color) }
    private var filamentVersions: [Int]? {
        let library = library
        let members = members
        let revisions = members.compactMap { library[$0.spool]?.version }
        return revisions.count == members.count && members.count >= 2 ? revisions : nil
    }
    private var waitingForSync: Bool {
        record.flag("pending") || studio.hasPendingChanges(in: "filaments", ids: Set(members.map(\.spool)),
                                                           fields: ["name", "material", "color", "diameter_mm"])
    }
    private var profiles: [PhonePrintProfileOption] { PhonePrintProfilePicker.options(in: studio) }
    private var presetSource: UUID? { studio.online && !studio.opening ? studio.connectionID : nil }
    private var processes: PhonePaletteProcesses? {
        guard standardProcesses?.connection == studio.connectionID else { return nil }
        return standardProcesses?.value
    }
    private var machine: String {
        if let machineSelection, machineSelection.connection == studio.connectionID { return machineSelection.value }
        return processes?.preferred ?? ""
    }
    private var canPrepare: Bool {
        presetSource != nil && processes != nil && !preparing && currentRecord != nil && !waitingForSync && filamentVersions != nil &&
            (machine != "profile" || (profile.choice != nil && !profile.needsReview(using: profiles)))
    }
    var body: some View {
        let source = presetSource
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                PhoneHeading(title: record.title, detail: record.text("focus"))
                PhonePaletteStrip(members: members)
                if !record.text("notes").isEmpty { Text(record.text("notes")).textSelection(.enabled) }
                let devices = studio.records("devices").filter { $0.recordID != nil }
                let reports = studio.online ? studio.printerStatus : [:]
                let loads = StudioPaletteLoad.assignments(devices: devices, reports: reports)
                let statusAvailable = devices.isEmpty || !reports.isEmpty
                ForEach(members, id: \.spool) { member in
                    HStack {
                        Circle().fill(PhoneColor.filament(member.color)).frame(width: 20, height: 20)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(member.name)
                            if !member.role.isEmpty {
                                Text(member.role).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(loadSummary(loads[member.spool], statusAvailable: statusAvailable))
                                .font(.caption).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer()
                        Text("\(member.parts) parts").font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                    }
                }
                Picker("Palette form", selection: $layout) { Text("Joined chip").tag("chip"); Text("Separate pieces").tag("pieces") }
                    .pickerStyle(.segmented)
                PhoneMeshStage(resource: "previews/palette", bodyFields: [
                    "layout": .string(layout), "parts": .array(members.map { .int($0.parts) }),
                ], subject: record.id, color: partColors.first ?? "#8d928e", colors: partColors)
                .frame(height: 212)
                Picker("Export settings", selection: Binding(get: { machine }, set: {
                    guard let source, source == presetSource else { return }
                    machineSelection = (source, $0)
                })) {
                    Text("Portable geometry").tag("")
                    ForEach(processes?.models ?? [], id: \.self) { Text("\($0) · Standard 0.20 mm").tag($0) }
                    if !profiles.isEmpty || machine == "profile" { Text("Saved print profile").tag("profile") }
                }.disabled(processes == nil || preparing)
                if machine == "profile" {
                    PhonePrintProfilePicker(selection: $profile, profiles: profiles, emptyTitle: "Choose profile")
                        .disabled(preparing)
                }
                if waitingForSync {
                    Text("Waiting for the palette’s changes to sync before preparing a plate.").foregroundStyle(.secondary)
                }
                Button("Share 3MF", systemImage: "square.and.arrow.up") { export() }
                    .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill)
                    .disabled(!canPrepare)
                if studio.hostSlicerName != nil {
                    Button("Open in slicer on Studio host", systemImage: "arrow.up.right.square") {
                        launchSource = studio.connectionID
                    }
                    .disabled(!canPrepare)
                    .confirmationDialog("Open on Studio host?", isPresented: Binding(
                        get: { launchSource != nil }, set: { if !$0 { launchSource = nil } }
                    ), titleVisibility: .visible, presenting: launchSource) { source in
                        Button("Open in slicer") { export(onHost: source) }
                    } message: { _ in
                        Text("This opens the prepared palette in the slicer on your Studio host.")
                    }
                }
                if preparing { ProgressView("Preparing 3MF") }
                if let issue { PhoneProblem(message: issue) }
                if let openedIn { Text("Sent to \(openedIn) on the Studio host.").foregroundStyle(.secondary) }
            }.padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Palette").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Palette actions", systemImage: "ellipsis.circle") {
                    Button("Edit", systemImage: "pencil") { editing = true }
                    Button("Delete", systemImage: "trash", role: .destructive) { removing = true }
                }.disabled(record.flag("pending"))
            }
        }
        .onAppear { if record.text("focus") == "Material" { layout = "pieces" } }
        .onChange(of: studio.connectionID) { _, _ in profile = PhonePrintProfileSelection() }
        .task(id: source) { await loadProcesses(source) }
        .sheet(isPresented: $editing) { PhonePaletteEditor(record: record) }
        .modifier(PhoneShare(url: $share))
        .confirmationDialog("Delete this palette?", isPresented: $removing, titleVisibility: .visible) {
            Button("Delete palette", role: .destructive) {
                Task {
                    do { try await studio.save(collection: "palettes", record: record, fields: nil, deleting: true); dismiss() }
                    catch { issue = error.localizedDescription }
                }
            }
        }
    }

    private func loadSummary(_ placements: [StudioPaletteLoad]?, statusAvailable: Bool) -> String {
        guard let placements else { return statusAvailable ? "No known load" : "Load status unavailable" }
        return placements.map(\.title).joined(separator: ", ")
    }

    private func loadProcesses(_ source: UUID?) async {
        guard let source, !Task.isCancelled, source == presetSource, processes == nil, let api = studio.api else { return }
        let presets: StudioProcessPresets? = try? await api.read("process-presets")
        guard !Task.isCancelled, source == presetSource else { return }
        standardProcesses = (source, PhonePaletteProcesses(presets, printers: studio.records("devices")))
    }

    private func export(onHost hostSource: UUID? = nil) {
        let source = hostSource ?? studio.connectionID
        guard canPrepare, source == studio.connectionID, let id = record.recordID,
              let revision = record.version, let selectedVersions = filamentVersions else { return }
        let selectedProfile = machine == "profile" ? profile.choice : nil
        var values: StudioFields = ["palette_id": .int(id), "version": .int(revision), "layout": .string(layout),
                                    "filament_versions": .array(selectedVersions.map(StudioValue.int))]
        if machine == "profile" {
            guard selectedProfile != nil else { return }
            do {
                try profile.writeFields(into: &values, using: profiles)
            } catch {
                issue = error.localizedDescription
                return
            }
        } else if !machine.isEmpty {
            values["standard_machine"] = .string(machine)
        }
        preparing = true
        issue = nil
        openedIn = nil
        Task {
            defer { preparing = false }
            do {
                guard source == studio.connectionID, !studio.opening else { throw StudioConnectionIssue.changedStudio }
                guard currentRecord?.version == revision, filamentVersions == selectedVersions, !waitingForSync else {
                    throw StudioAPIError.http(409, "A palette filament changed. Review the palette before preparing the plate.")
                }
                if hostSource != nil {
                    openedIn = try await studio.openInHostSlicer(.palette, fields: values, connectionID: source)
                } else {
                    share = try await studio.download("exports/palette", body: values, fallback: "palette.3mf")
                }
            } catch {
                guard source == studio.connectionID else { return }
                if profile.invalidate(after: error, submitted: selectedProfile) {
                    await studio.refresh(force: true)
                    issue = PhonePrintProfileSelection.reviewMessage
                } else if let failure = error as? StudioAPIError, failure.status == 409 {
                    await studio.refreshAfterWrite(connectionID: source)
                    issue = failure.localizedDescription
                } else {
                    issue = error.localizedDescription
                }
            }
        }
    }
}

private struct PhonePaletteEditor: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let record: StudioRecord?
    @State private var name: String
    @State private var focus: String
    @State private var notes: String
    @State private var members: [PhonePaletteMember]
    @State private var issue: String?
    @State private var saving = false

    init(record: StudioRecord? = nil) {
        self.record = record
        _name = State(initialValue: record?.title ?? "")
        _focus = State(initialValue: record?.text("focus", fallback: "Color") ?? "Color")
        _notes = State(initialValue: record?.text("notes") ?? "")
        _members = State(initialValue: PhonePaletteMember.read(record))
    }

    private var filaments: [StudioRecord] { studio.records("filaments").filter { $0.recordID != nil } }
    private var remaining: [StudioRecord] { filaments.filter { row in !members.contains { $0.spool == row.recordID } } }
    private var previewMembers: [PhonePaletteMember] {
        members.map { member in
            var result = member
            if let row = filaments.first(where: { $0.recordID == member.spool }) { result.name = row.title; result.color = row.text("color") }
            return result
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Palette name", text: $name)
                    Picker("Type", selection: $focus) {
                        ForEach(["Color", "Material", "Color & material"], id: \.self) { Text($0).tag($0) }
                    }
                    if !members.isEmpty { PhonePaletteStrip(members: previewMembers) }
                    TextField("Notes", text: $notes, axis: .vertical)
                }
                Section("Filaments in print order") {
                    ForEach($members) { $member in
                        VStack(alignment: .leading, spacing: 6) {
                            Picker("Filament", selection: $member.spool) {
                                ForEach(filaments) { Text($0.title).tag($0.recordID ?? 0) }
                            }
                            TextField("Role", text: $member.role)
                            Stepper("Relative parts: \(member.parts)", value: $member.parts, in: 1...99)
                        }
                    }
                    .onDelete { members.remove(atOffsets: $0) }
                    .onMove { members.move(fromOffsets: $0, toOffset: $1) }
                    Button("Add filament", systemImage: "plus") {
                        if let id = remaining.first?.recordID { members.append(PhonePaletteMember(spool: id)) }
                    }.disabled(remaining.isEmpty || members.count >= 32)
                }
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle(record == nil ? "New palette" : "Edit palette")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).disabled(saving || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || members.count < 2) }
                ToolbarItem(placement: .bottomBar) { EditButton() }
            }
        }
    }

    private func save() {
        guard Set(members.map(\.spool)).count == members.count else { issue = "Choose different filaments for each band."; return }
        saving = true
        let values: StudioFields = ["name": .string(name), "focus": .string(focus), "notes": .string(notes), "members": .array(members.map {
            .object(["spool_id": .int($0.spool), "role": .string($0.role), "parts": .int($0.parts)])
        })]
        Task {
            defer { saving = false }
            do { try await studio.save(collection: "palettes", record: record, fields: values); dismiss() }
            catch { issue = error.localizedDescription }
        }
    }
}
