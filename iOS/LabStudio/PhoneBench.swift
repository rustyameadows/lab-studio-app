import SwiftUI
import UniformTypeIdentifiers

struct PhoneBench: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var queue = Queue.waiting
    @State private var selected: String?
    @State private var viewingBack = false
    @State private var tool: Tool?
    @State private var importedShape: String?
    @State private var profile = PhonePrintProfileSelection()
    @State private var showImporter = false
    @State private var file: URL?
    @State private var slicerReview: SwatchExport?
    @State private var openedIn: String?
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

    private struct SwatchExport {
        let connectionID: UUID
        let fields: StudioFields
        let profile: PhonePrintProfileOption?
    }

    private var spools: [StudioRecord] { studio.records("filaments") }
    private var visible: [StudioRecord] { spools.filter { $0.flag("swatched") == (queue == .printed) } }
    private var selectedSpool: StudioRecord? {
        guard let selected else { return nil }
        let id = studio.swatchBenchFilamentID(for: selected)
        return visible.first { $0.id == id }
    }
    private var needsFilamentSelection: Bool {
        selected != nil && selectedSpool == nil
    }
    private var spool: StudioRecord? { needsFilamentSelection ? nil : (selectedSpool ?? visible.first) }
    private var profiles: [PhonePrintProfileOption] { PhonePrintProfilePicker.options(in: studio) }
    private var previewRecipe: StudioFields? { needsFilamentSelection ? nil : studio.swatchBenchRecipe(for: spool) }
    private var exportRecipe: StudioFields? {
        guard !needsFilamentSelection else { return nil }
        return studio.swatchBenchRecipe(for: spool, usingPrintProfile: profile.choice != nil)
    }
    private var queueRecipe: StudioFields? { studio.swatchBenchLibraryRecipe(waitingOnly: true) }
    private var libraryRecipe: StudioFields? { studio.swatchBenchLibraryRecipe(waitingOnly: false) }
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
                        Text(spool?.title ?? (needsFilamentSelection ? "Choose a filament" : "Sample swatch"))
                            .font(.title2.weight(.semibold))
                        let shape = studio.swatchStyle["style"]?.string ?? "medallion"
                        Text(studio.records("custom-swatches").first(where: { $0.id == shape })?.title
                            ?? shape.capitalized).foregroundStyle(.secondary)
                    }
                    if let previewRecipe {
                        PhoneMeshStage(resource: "previews/swatch", bodyFields: previewRecipe,
                                       subject: spool?.id ?? "sample", color: colors[0], colors: colors,
                                       camera: viewingBack ? .bottom : .orbit)
                            .frame(height: 260)
                            .overlay(alignment: .topLeading) {
                                Button(viewingBack ? "View front" : "View back", systemImage: "arrow.triangle.2.circlepath") {
                                    viewingBack.toggle()
                                }
                                .buttonStyle(.bordered).padding(10)
                            }
                    } else if needsFilamentSelection {
                        Text("The selected filament is no longer in this queue. Choose another filament to preview.")
                            .foregroundStyle(.secondary)
                    } else {
                        ContentUnavailableView("Swatch waiting to sync", systemImage: "arrow.triangle.2.circlepath",
                                               description: Text("Resolve pending filament edits in Studio to preview this swatch."))
                            .frame(minHeight: 160)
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
                    Button("Import STL…", systemImage: "square.and.arrow.down") { showImporter = true }
                } label: {
                    Label("Bench tools", systemImage: "ellipsis.circle")
                }
                .disabled(!studio.online || busy)
            }
        }
        .sheet(item: $tool, onDismiss: { importedShape = nil }) { next in
            if next == .style {
                PhoneSwatchStyle(filament: spool, initialShape: importedShape)
            } else {
                PhoneBenchBuilder(stand: next == .stand, filament: spool)
            }
        }
        .modifier(PhoneShare(url: $file))
        .fileImporter(isPresented: $showImporter,
                      allowedContentTypes: [UTType(filenameExtension: "stl") ?? .data, .json],
                      allowsMultipleSelection: true) { result in
            run { try await importSwatches(result.get()) }
        }
        .confirmationDialog("Open on Studio host?", isPresented: Binding(
            get: { slicerReview != nil }, set: { if !$0 { slicerReview = nil } }
        ), titleVisibility: .visible, presenting: slicerReview) { review in
            Button("Open in slicer") { run { try await exportSwatch(review, onHost: true) } }
        } message: { _ in
            Text("This opens the swatch in the slicer on your Studio host.")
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
            if studio.hostSlicerName != nil {
                Button("Open in slicer on Studio host", systemImage: "arrow.up.right.square") {
                    do { slicerReview = try prepareSwatchExport() }
                    catch { issue = error.localizedDescription }
                }
                    .buttonStyle(.bordered)
                    .disabled(exportRecipe == nil || profile.needsReview(using: profiles))
            }
            if (exportRecipe == nil && !needsFilamentSelection) || queueRecipe == nil || libraryRecipe == nil {
                Text("Some exports are waiting for filament edits to sync.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if let openedIn { Text("Sent to \(openedIn) on the Studio host.").foregroundStyle(.secondary) }
        }
        .disabled(!studio.online || busy)
    }

    @ViewBuilder private var exportButtons: some View {
        Button("Share swatch", systemImage: "square.and.arrow.up") {
            do {
                let review = try prepareSwatchExport()
                run { try await exportSwatch(review, onHost: false) }
            } catch { issue = error.localizedDescription }
        }
        .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill)
        .controlSize(.large)
        .disabled(exportRecipe == nil || profile.needsReview(using: profiles))
        Menu {
            Button("Share print queue") { shareLibrary(waitingOnly: true) }
                .disabled(queueRecipe == nil)
            Button("Share full library") { shareLibrary(waitingOnly: false) }
                .disabled(libraryRecipe == nil)
        } label: {
            Label("Batch exports", systemImage: "tray.full")
        }
        .buttonStyle(.bordered)
        .controlSize(.large)
        .disabled(spools.isEmpty || (queueRecipe == nil && libraryRecipe == nil))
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
                    let startQueue = queue
                    let startSelection = selected
                    let source = studio.connectionID
                    run {
                        var values = spool.fields
                        values["swatched"] = .bool(!spool.flag("swatched"))
                        try await studio.save(collection: "filaments", record: spool, fields: values)
                        if startQueue == .waiting, queue == startQueue, selected == startSelection, studio.connectionID == source {
                            selected = StudioSwatchQueue.nextPending(after: spool.id, in: spools)
                        }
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
        openedIn = nil
        Task {
            defer { busy = false }
            do { try await action() }
            catch { issue = error.localizedDescription }
        }
    }

    private func importSwatches(_ urls: [URL]) async throws {
        guard let result = try await studio.importCustomSwatches(urls, from: studio.connectionID) else { return }
        if let last = result.lastImportedID, result.message == nil {
            importedShape = last
            tool = .style
        }
        issue = result.message
    }

    private func shareLibrary(waitingOnly: Bool) {
        guard let fields = studio.swatchBenchLibraryRecipe(waitingOnly: waitingOnly) else {
            issue = "Sync pending filament edits before sharing this batch."
            return
        }
        let source = studio.connectionID
        run {
            guard source == studio.connectionID else { throw StudioAPIError.studioChanged }
            do {
                file = try await studio.download("exports/library", body: fields,
                                                 fallback: waitingOnly ? "print-queue.zip" : "lab-studio-swatches.zip")
            } catch let failure as StudioAPIError where failure.status == 409 {
                await studio.refreshAfterWrite(connectionID: source)
                throw failure
            }
        }
    }

    private func prepareSwatchExport() throws -> SwatchExport {
        guard !needsFilamentSelection else { throw StudioAPIError.http(409, "Choose a filament to export its swatch.") }
        guard var fields = exportRecipe else {
            throw StudioAPIError.http(409, "Sync pending filament edits before exporting this swatch.")
        }
        try profile.writeFields(into: &fields, using: profiles)
        return SwatchExport(connectionID: studio.connectionID, fields: fields, profile: profile.choice)
    }

    private func exportSwatch(_ review: SwatchExport, onHost: Bool) async throws {
        guard review.connectionID == studio.connectionID else { throw StudioAPIError.studioChanged }
        if onHost, try prepareSwatchExport().fields != review.fields {
            throw StudioAPIError.http(409, "The swatch changed. Review the swatch before opening the slicer.")
        }
        do {
            if onHost {
                openedIn = try await studio.openInHostSlicer(.swatch, fields: review.fields, connectionID: review.connectionID)
            } else {
                file = try await studio.download("exports/swatch", body: review.fields,
                                                 fallback: review.profile == nil ? "swatch.stl" : "swatch.3mf")
            }
        } catch {
            if review.connectionID == studio.connectionID, profile.invalidate(after: error, submitted: review.profile) {
                await studio.refreshAfterWrite(connectionID: review.connectionID)
                throw StudioAPIError.http(409, PhonePrintProfileSelection.reviewMessage)
            }
            if let failure = error as? StudioAPIError,
               failure.status == 409 || (failure.status == 400 &&
                   failure.localizedDescription.localizedCaseInsensitiveContains("swatch style changed")) {
                await studio.refreshAfterWrite(connectionID: review.connectionID)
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

private extension PhoneStudio {
    func importCustomSwatches(_ urls: [URL], from source: UUID) async throws -> PhoneSwatchImport.Result? {
        guard source == connectionID else { throw StudioAPIError.studioChanged }
        guard online, !opening, let api else { throw StudioAPIError.retry }
        let result = await PhoneSwatchImport(urls).upload { fields in
            guard source == connectionID, !opening else { throw StudioAPIError.studioChanged }
            return try await api.write("custom-swatches", method: "POST", body: fields)
        }
        if result.importedCount > 0 { await refreshAfterWrite(connectionID: source) }
        return source == connectionID && !opening ? result : nil
    }
}

private struct PhoneSwatchStyle: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let filament: StudioRecord?
    var initialShape: String? = nil
    @State private var shape = "medallion"
    @State private var face = "front"
    @State private var relief = "raised"
    @State private var markings: Set<String> = []
    @State private var textFilament = "same"
    @State private var sticker = false
    @State private var showStand = false
    @State private var comparisonDraft: StudioSwatchDraft?
    @State private var version: Int?
    @State private var saving = false
    @State private var showingImporter = false
    @State private var importing = false
    @State private var importSource: UUID?
    @State private var importedShape: StudioRecord?
    @State private var issue: String?

    private let names = [("brand", "Brand"), ("material", "Material"), ("color", "Color name"), ("id", "Filament ID")]
    private var previewColors: [String] {
        let base = filament?.text("color", fallback: "#aba49a") ?? "#aba49a"
        return accent.map { [base, $0] } ?? [base]
    }
    private var accent: String? { StudioSwatchDraft.accentColor(fields: request, library: studio.records("filaments")) }
    private var draft: StudioSwatchDraft? { version.map { StudioSwatchDraft(fields: request, version: $0) } }
    private var busy: Bool { saving || importing }
    private var customShapes: [StudioRecord] {
        let saved = studio.records("custom-swatches")
        guard let importedShape, !saved.contains(where: { $0.id == importedShape.id }) else { return saved }
        return saved + [importedShape]
    }
    private var request: StudioFields {
        [
            "style": .string(shape), "sticker": .bool(sticker), "label": .bool(!markings.isEmpty),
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
                    previewStage
                        .frame(height: 210)
                        .listRowInsets(EdgeInsets())
                    Toggle("Show stand", isOn: $showStand).disabled(draft == nil)
                }
                Section("Shape and lettering") {
                    Picker("Shape", selection: $shape) {
                        ForEach(PhoneBenchBuilder.shapes, id: \.self) { Text($0.capitalized).tag($0) }
                        ForEach(customShapes) { Text($0.title).tag($0.id) }
                    }
                    Button("Import STL…", systemImage: "square.and.arrow.down") {
                        importSource = studio.connectionID
                        showingImporter = true
                    }
                    .disabled(busy || version == nil || !studio.online || studio.opening)
                    if importing { ProgressView("Importing custom shapes") }
                    Picker("Marking face", selection: $face) {
                        Text("Front").tag("front")
                        Text("Back").tag("back")
                    }
                    Picker("Lettering", selection: $relief) {
                        Text("Raised").tag("raised")
                        Text("Recessed").tag("recessed")
                    }
                    Picker("Lettering material", selection: $textFilament) {
                        Text(relief == "recessed" ? "Unfilled engraving" : "Same filament").tag("same")
                        Text("Choose in slicer").tag("slicer")
                        ForEach(studio.records("filaments").filter { $0.recordID != nil }) {
                            Text($0.title).tag($0.id)
                        }
                    }
                    if PhoneBenchBuilder.shapes.contains(shape) { Toggle("Sticker recess", isOn: $sticker) }
                }
                Section("Markings") {
                    ForEach(names, id: \.0) { key, title in
                        Toggle(title, isOn: Binding(get: { markings.contains(key) }, set: { enabled in
                            if enabled { markings.insert(key) } else { markings.remove(key) }
                        }))
                    }
                }
                let title = customShapes.first { $0.id == shape }?.title ?? shape.capitalized
                PhoneMarkingProof(fields: request, shapes: [.init(id: shape, title: title)])
                Section {
                    Button("Print comparison", systemImage: "square.grid.2x2") { comparisonDraft = draft }
                        .disabled(busy || draft == nil || !studio.online)
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle("Swatch Style")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(busy || version == nil || !studio.online)
                }
            }
        }
        .onAppear {
            guard version == nil else { return }
            let style = studio.swatchStyle
            if let initialShape, studio.records("custom-swatches").contains(where: { $0.id == initialShape }) {
                shape = initialShape
            } else {
                shape = style["style"]?.string ?? "medallion"
            }
            face = style["mark_face"]?.string ?? "front"
            relief = style["mark_relief"]?.string ?? "raised"
            markings = Set(style["fields"]?.array?.compactMap(\.string) ?? [])
            textFilament = style["text_filament"]?.string ?? style["text_filament"]?.int.map(String.init) ?? "same"
            sticker = style["sticker"]?.bool ?? false
            version = style["version"]?.int
        }
        .sheet(item: $comparisonDraft) { draft in
            PhoneBenchBuilder(stand: false, filament: filament, comparisonDraft: draft)
        }
        .fileImporter(isPresented: $showingImporter,
                      allowedContentTypes: [UTType(filenameExtension: "stl") ?? .data, .json],
                      allowsMultipleSelection: true, onCompletion: importSwatches)
        .interactiveDismissDisabled(busy)
    }

    @ViewBuilder private var previewStage: some View {
        if showStand, let draft {
            let samples = StudioSwatchDraft.standSamples(front: filament, library: studio.records("filaments"))
            let colors = StudioSwatchDraft.standColors(samples: samples, accent: accent)
            PhoneMeshStage(resource: "previews/stand", bodyFields: draft.standPreview(settings: studio.standStyle, samples: samples),
                           subject: shape, color: colors[0], colors: colors)
        } else {
            PhoneMeshStage(resource: "previews/swatch", bodyFields: request, subject: shape,
                           color: previewColors[0], colors: previewColors, camera: face == "back" ? .bottom : .orbit)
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

    private func importSwatches(_ selection: Result<[URL], any Error>) {
        guard !busy, let source = importSource, let original = version else { return }
        importSource = nil
        importing = true
        issue = nil
        Task {
            defer { importing = false }
            do {
                guard let result = try await studio.importCustomSwatches(selection.get(), from: source) else { return }
                version = result.advancingStyleVersion(from: original)
                if let last = result.lastImportedShape {
                    importedShape = last
                    shape = last.id
                }
                issue = result.message
            } catch { issue = error.localizedDescription }
        }
    }
}

private struct PhoneBenchBuilder: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let stand: Bool
    let comparisonDraft: StudioSwatchDraft?
    @State private var included: Set<String>
    @State private var comparisonFilamentID: Int
    @State private var layout = "strip"
    @State private var capacity = 12
    @State private var stacks = 1
    @State private var spacing = 4.0
    @State private var clearance = 0.5
    @State private var fill = "full"
    @State private var standReview: StandReview?
    @State private var version: Int?
    @State private var busy = false
    @State private var issue: String?
    @State private var file: URL?
    @State private var launchSource: UUID?
    @State private var openedIn: String?

    private struct StandReview {
        let preview: StudioFields
        let connection: UUID
        let scope: PhonePreviewScope?
        let measurement: StudioStandMeasurement?
    }

    static let shapes = ["medallion", "viewfinder", "tile", "capsule"]

    init(stand: Bool, filament: StudioRecord?, comparisonDraft: StudioSwatchDraft? = nil) {
        self.stand = stand
        self.comparisonDraft = comparisonDraft
        let shape = comparisonDraft?.shape
        _included = State(initialValue: Set(shape.map { Self.shapes.contains($0) ? Self.shapes : [$0] } ?? Self.shapes))
        _comparisonFilamentID = State(initialValue: filament?.recordID ?? 0)
    }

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
    private var selectedShapes: [String] { models.map(\.key).filter(included.contains) }
    private var comparisonFilaments: [StudioRecord] { studio.records("filaments").filter { $0.recordID != nil } }
    private var comparisonFilament: StudioRecord? { comparisonFilaments.first { $0.recordID == comparisonFilamentID } }
    private var fields: StudioFields {
        if stand {
            var payload: StudioFields = ["stand": .object(standFields)]
            payload["house_version"] = studio.swatchStyle["version"]
            return payload
        }
        let filamentID = comparisonFilament?.recordID ?? 0
        if let comparisonDraft { return comparisonDraft.comparison(shapes: selectedShapes, filamentID: filamentID) }
        var payload = studio.swatchStyle
        payload["shapes"] = .array(selectedShapes.map(StudioValue.string))
        payload["filament_id"] = .int(filamentID)
        return payload
    }
    private var samples: [StudioSwatchDraft.Sample] { StudioSwatchDraft.standSamples(front: nil, library: comparisonFilaments) }
    private var preview: StudioFields? {
        if !stand && selectedShapes.isEmpty { return nil }
        var payload = fields
        if stand {
            payload["fill"] = .string(fill)
            payload["filament_ids"] = .array(fill == "empty" ? [] : samples.map { .int($0.filamentID) })
        }
        return payload
    }
    private var target: String { stand ? "stand" : "comparison" }
    private var currentStandReview: StandReview? {
        guard let standReview, standReview.preview == preview, standReview.connection == studio.connectionID,
              standReview.scope == studio.previewScope(for: "previews/stand") else { return nil }
        return standReview
    }
    private var canExport: Bool {
        guard let preview, !studio.previewWaitsForFilamentSync("previews/" + target, body: preview) else { return false }
        return !stand || currentStandReview != nil
    }
    private var colors: [String] {
        if stand {
            return StudioSwatchDraft.standColors(samples: samples,
                accent: StudioSwatchDraft.accentColor(fields: studio.swatchStyle, library: comparisonFilaments))
        }
        let base = comparisonFilament?.text("color", fallback: "#aba49a") ?? "#aba49a"
        let accent = StudioSwatchDraft.accentColor(fields: fields, library: comparisonFilaments)
        return accent.map { [base, $0] } ?? [base]
    }

    var body: some View {
        NavigationStack {
            Form {
                meshPreview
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
                        Picker("Filament", selection: $comparisonFilamentID) {
                            Text("Sample filament").tag(0)
                            ForEach(comparisonFilaments) { Text($0.title).tag($0.recordID ?? 0) }
                        }
                        ForEach(models, id: \.key) { model in
                            Toggle(model.name, isOn: Binding(get: { included.contains(model.key) }, set: { enabled in
                                if enabled { included.insert(model.key) } else { included.remove(model.key) }
                            }))
                        }
                    }
                    PhoneMarkingProof(fields: fields, shapes: models.filter { included.contains($0.key) }.map {
                        .init(id: $0.key, title: $0.name)
                    })
                }
                exportActions
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle(stand ? "Stand Maker" : "Print Comparison")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .modifier(PhoneShare(url: $file))
            .confirmationDialog("Open on Studio host?", isPresented: Binding(
                get: { launchSource != nil }, set: { if !$0 { launchSource = nil } }
            ), titleVisibility: .visible, presenting: launchSource) { source in
                Button("Open in slicer") {
                    guard canExport, source == studio.connectionID else { return }
                    let payload = fields
                    run {
                        let kind: StudioSlicerKind = stand ? .stand : .comparison
                        openedIn = try await studio.openInHostSlicer(kind, fields: payload, connectionID: source)
                    }
                }
            } message: { _ in
                Text("This opens the prepared model in the slicer on your Studio host.")
            }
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

    private var meshPreview: some View {
        Section {
            PhoneMeshStage(resource: "previews/" + target, bodyFields: preview, subject: target,
                           color: colors[0], colors: colors, onRendered: { fields, connection, response in
                               reviewStand(fields, connection, response)
                           })
                .frame(height: 225)
                .listRowInsets(EdgeInsets())
            if let review = currentStandReview {
                if let measure = review.measurement {
                    LabeledContent("Size", value: measure.size)
                    Text(measure.occupancy).foregroundStyle(.secondary)
                } else {
                    Text("Stand dimensions unavailable").foregroundStyle(.secondary)
                }
            }
        }
    }

    private var exportActions: some View {
        Section {
            Button(stand ? "Share STL" : "Share 3MF", systemImage: "square.and.arrow.up") {
                guard canExport else { return }
                let payload = fields
                let source = studio.connectionID
                run {
                    guard source == studio.connectionID else { throw StudioAPIError.studioChanged }
                    let fallback = stand ? "swatch-stand.stl" : "swatch-comparison.3mf"
                    file = try await studio.download("exports/" + target, body: payload, fallback: fallback)
                }
            }
            .disabled(!canExport)
            if studio.hostSlicerName != nil {
                Button("Open in slicer on Studio host", systemImage: "arrow.up.right.square") {
                    launchSource = studio.connectionID
                }
                .disabled(!canExport)
            }
            if stand {
                Button("Save stand settings") {
                    guard canExport, let version else { return }
                    let source = studio.connectionID
                    var payload = standFields
                    payload["version"] = .int(version)
                    run { try await saveStand(payload, connection: source) }
                }.disabled(version == nil || !canExport)
            }
            if let openedIn { Text("Sent to \(openedIn) on the Studio host.").foregroundStyle(.secondary) }
        }
        .disabled(!studio.online || busy)
    }

    private func reviewStand(_ preview: StudioFields, _ connection: UUID, _ response: HTTPURLResponse) {
        guard stand else { return }
        standReview = StandReview(preview: preview, connection: connection, scope: studio.previewScope(for: "previews/stand"),
                                  measurement: StudioStandMeasurement(
                                      sizeHeader: response.value(forHTTPHeaderField: "X-Stand-Size"), preview: preview))
    }

    private func run(_ action: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        issue = nil
        openedIn = nil
        Task {
            defer { busy = false }
            do { try await action() }
            catch { issue = error.localizedDescription }
        }
    }

    private func saveStand(_ values: StudioFields, connection: UUID) async throws {
        guard connection == studio.connectionID, !studio.opening else { throw StudioAPIError.studioChanged }
        guard studio.online, let api = studio.api else { throw StudioAPIError.retry }
        let saved: StudioFields = try await api.write("stand-style", method: "PUT", body: values)
        guard connection == studio.connectionID else { return }
        version = saved["version"]?.int
        await studio.refresh(force: true)
    }
}

private struct PhoneMarkingProof: View {
    @Environment(PhoneStudio.self) private var studio
    let fields: StudioFields
    let shapes: [StudioMarkingProof.Shape]
    @State private var result: Result?
    @State private var attempt = 0

    private struct Request: Equatable {
        let connection: UUID
        let online: Bool
        let waitsForSync: Bool
        let fields: StudioFields
        let shapes: [StudioMarkingProof.Shape]
        let filamentRevision: Int?
        let shapeRevisions: [Int?]
        let attempt: Int
    }

    private struct Result {
        enum Content {
            case ready([StudioMarkingProof.Group])
            case failed(String)
        }
        let request: Request
        let content: Content
    }

    private var request: Request? {
        guard let payload = StudioMarkingProof.request(fields: fields, shapes: shapes) else { return nil }
        let filamentID = payload["filament_id"]?.int
        let filament = studio.records("filaments").first { $0.recordID == filamentID && filamentID != nil }
        let customShapes = studio.records("custom-swatches")
        return Request(connection: studio.connectionID, online: studio.online && !studio.opening,
                       waitsForSync: studio.previewWaitsForFilamentSync("previews/markings", body: payload),
                       fields: payload, shapes: shapes, filamentRevision: filament?.version,
                       shapeRevisions: shapes.map { shape in customShapes.first { $0.id == shape.id }?.version }, attempt: attempt)
    }

    var body: some View {
        if let request {
            Section("Printed lettering") {
                if request.waitsForSync {
                    Text("Waiting for the selected filament changes to sync.").foregroundStyle(.secondary)
                } else if let result, result.request == request {
                    switch result.content {
                    case .ready(let groups):
                        ForEach(groups) { group in
                            VStack(alignment: .leading, spacing: 6) {
                                if request.shapes.count > 1 { Text(group.titles.joined(separator: " · ")).font(.subheadline.weight(.medium)) }
                                lettering(group.lettering)
                            }
                            .padding(.vertical, 3)
                        }
                    case .failed(let message):
                        PhoneProblem(message: message)
                        Button("Retry lettering preview") { attempt += 1 }
                    }
                } else if request.online {
                    ProgressView("Checking lettering")
                } else {
                    Text("Connect to Studio to check lettering.").foregroundStyle(.secondary)
                }
            }
            .task(id: request) { await load(request) }
        }
    }

    @ViewBuilder private func lettering(_ proof: StudioMarkingProof.Lettering) -> some View {
        switch proof {
        case .fitted(let lines, let shortened, let missing):
            Text(lines.isEmpty ? "No lettering" : lines.joined(separator: "\n"))
                .font(.system(.body, design: .monospaced)).textSelection(.enabled)
            if shortened {
                Label("The lettering was abbreviated to fit.", systemImage: "textformat.size.smaller")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if !missing.isEmpty {
                Text("Missing text: \(missing.map(StudioMarkingProof.fieldTitle).joined(separator: ", "))")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        case .unavailable(let message):
            PhoneProblem(message: message)
        }
    }

    private func load(_ request: Request) async {
        guard !Task.isCancelled, request == self.request else { return }
        result = nil
        guard request.online, !request.waitsForSync, let api = studio.api else { return }
        do {
            try await Task.sleep(for: .milliseconds(170))
            guard request == self.request else { return }
            let response: StudioFields = try await api.write("previews/markings", method: "POST", body: request.fields)
            guard !Task.isCancelled, request == self.request else { return }
            result = Result(request: request, content: .ready(StudioMarkingProof.groups(request.shapes, response: response)))
        } catch where !Task.isCancelled && request == self.request {
            result = Result(request: request, content: .failed(error.localizedDescription))
        } catch {}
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
    var onRendered: (@MainActor (StudioFields, UUID, HTTPURLResponse) -> Void)? = nil
    var method = PhonePreviewMethod.post
    @State private var result: ResultMesh?
    @State private var issue: String?

    private struct Request: Equatable {
        let connection: UUID
        let online: Bool
        let waitsForSync: Bool
        let scope: PhonePreviewScope?
        let resource: String
        let method: PhonePreviewMethod
        let subject: String
        let body: StudioFields?
    }
    private struct ResultMesh {
        let request: Request
        let data: Data
        let isSaved: Bool
    }
    private var request: Request {
        Request(connection: studio.connectionID, online: studio.online && !studio.opening,
                waitsForSync: bodyFields.map { studio.previewWaitsForFilamentSync(resource, body: $0) } ?? false,
                scope: studio.previewScope(for: resource),
                resource: resource, method: method, subject: subject, body: bodyFields)
    }

    var body: some View {
        let previous = result.flatMap { mesh -> ResultMesh? in
            guard !request.waitsForSync, mesh.request.connection == request.connection, mesh.request.subject == subject,
                  mesh.request.resource == request.resource, mesh.request.method == request.method else { return nil }
            let exact = mesh.request.body == request.body && mesh.request.scope == request.scope
            return request.online || (request.scope != nil && exact) ? mesh : nil
        }
        ZStack {
            RoundedRectangle(cornerRadius: 22).fill(PhoneColor.panel)
            if request.waitsForSync {
                ContentUnavailableView("Preview waiting to sync", systemImage: "arrow.triangle.2.circlepath",
                                       description: Text("Waiting for the selected filament changes to sync."))
            } else if let result = previous, bodyFields != nil {
                StudioSTLPreview(data: result.data, colorHex: color, partColors: colors, camera: camera)
                    .clipShape(RoundedRectangle(cornerRadius: 22))
                if issue == nil && request.online && result.request != request {
                    ProgressView().padding(16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                        .allowsHitTesting(false)
                } else if result.isSaved || !request.online {
                    PhoneTag(title: "Saved preview").padding(10)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                        .allowsHitTesting(false)
                }
            } else if bodyFields != nil && issue == nil && (request.online || request.scope != nil) {
                ProgressView(request.online ? "Rendering model" : "Loading saved preview")
            } else {
                ContentUnavailableView(bodyFields == nil ? "Choose a model" : "Preview unavailable",
                                       systemImage: "cube",
                                       description: Text(issue ?? (request.online ? "" : "Connect to preview a model.")))
            }
        }
        .overlay(alignment: .bottom) {
            if previous != nil, let issue {
                Text(issue).font(.caption).foregroundStyle(.secondary).padding(8)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
                    .padding(8)
            }
        }
        .task(id: request) { [request] in
            issue = nil
            if !request.online, previous != nil { return }
            onMeshChange?(nil)
            guard request == self.request, !studio.opening, !request.waitsForSync, let body = request.body else { return }
            do {
                if request.online { try await Task.sleep(for: .milliseconds(180)) }
                let preview = try await studio.geometryPreview(request.resource, body: body, scope: request.scope,
                                                               connection: request.connection, method: request.method)
                guard !Task.isCancelled, request == self.request else { return }
                result = ResultMesh(request: request, data: preview.data, isSaved: preview.response == nil)
                onMeshChange?(preview.data)
                if let response = preview.response { onRendered?(body, request.connection, response) }
            } catch where !Task.isCancelled && request == self.request {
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
