import AppKit
import SwiftUI

struct StudioRecordsView: View {
    let page: StudioPage
    let studio: StudioWorkspace
    var openCatalog: (() -> Void)? = nil

    @State private var query = ""
    @State private var grid = true
    @State private var selection: String?
    @State private var editor: RecordEdit?
    @State private var removal: StudioRecord?
    @State private var errorMessage: String?
    @State private var removing = false

    private var collection: String { page.collection ?? "" }
    private var records: [StudioRecord] {
        let rows = studio.records(collection)
        guard page == .palettes else { return rows }
        let filaments = Dictionary(uniqueKeysWithValues: studio.records("filaments").compactMap { spool in
            spool.recordID.map { ($0, spool) }
        })
        return rows.map { row in
            guard let members = row.fields["members"]?.array else { return row }
            var palette = row
            palette.fields["members"] = .array(members.map { value in
                guard var member = value.object, let id = member["spool_id"]?.int, let spool = filaments[id]
                else { return value }
                for field in ["name", "material", "brand", "color"] { member[field] = spool.fields[field] }
                return .object(member)
            })
            return palette
        }
    }
    private var supportsGrid: Bool { page == .palettes }
    private var visibleRecords: [StudioRecord] {
        let terms = query.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        guard !terms.isEmpty else { return records }
        return records.filter { record in
            let fields = [
                record.title, record.text("brand"), record.text("material"), record.text("model"),
                record.text("category"), record.text("specification"), record.text("location"),
                record.text("kit"), record.text("code"), record.text("finish"), record.text("focus"),
                record.text("printer"), record.text("notes"), page == .library ? record.reference : "",
                record.fields["members"]?.array?.compactMap { $0.object?["name"]?.string }.joined(separator: " ") ?? ""
            ]
            let text = fields.joined(separator: " ")
            return terms.allSatisfy { text.localizedStandardContains($0) }
        }
    }
    var body: some View {
        Group {
            if page == .library {
                StudioFilamentLibrary(studio: studio, openCatalog: openCatalog) {
                    editor = RecordEdit(record: nil)
                } edit: { row in
                    editor = RecordEdit(record: row)
                } remove: { row in
                    removal = row
                }
            } else {
                recordBrowser
            }
        }
        .sheet(item: $editor) { request in
            StudioRecordEditor(page: page, studio: studio, record: request.record)
        }
        .confirmationDialog(
            "Delete \(removal?.title ?? "this record")?",
            isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
            presenting: removal
        ) { record in
            Button("Delete", role: .destructive) { Task { await remove(record) } }
        } message: { _ in
            Text("This removes the record from this studio and from connected Macs.")
        }
        .alert("Couldn’t delete record", isPresented: Binding(
            get: { errorMessage != nil }, set: { if !$0 { errorMessage = nil } }
        )) {
            Button("OK", role: .cancel) { errorMessage = nil }
        } message: {
            Text(errorMessage ?? "")
        }
        .onChange(of: studio.printerNavigation, initial: true) {
            guard page == .devices, let request = studio.printerNavigation else { return }
            query = ""
            selection = String(request.printerID)
        }
    }

    private var recordBrowser: some View {
        let records = visibleRecords
        let selected = records.first { $0.id == selection } ?? records.first
        return VStack(spacing: 0) {
            controls
            Divider()
            if records.isEmpty {
                emptyState
            } else {
                HSplitView {
                    browser(records, selected: selected)
                        .frame(minWidth: 200, idealWidth: supportsGrid && grid ? 405 : 284, maxWidth: 540)
                    if let selected {
                        StudioRecordDetail(page: page, studio: studio, record: selected, carrier: nil) {
                            editor = RecordEdit(record: selected)
                        } remove: {
                            removal = selected
                        }
                        .id(selected.id)
                        .frame(minWidth: 290, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }
        }
    }

    private var controls: some View {
        HStack(spacing: 11) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search \(page.recordPlural)", text: $query)
                    .textFieldStyle(.plain)
                if !query.isEmpty {
                    Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(8)
            .background(.quaternary.opacity(0.55), in: RoundedRectangle(cornerRadius: 8))
            .frame(maxWidth: 340)
            Spacer()
            if supportsGrid {
                Picker("Layout", selection: $grid) {
                    Image(systemName: "square.grid.2x2").accessibilityLabel("Grid").tag(true)
                    Image(systemName: "list.bullet").accessibilityLabel("List").tag(false)
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .fixedSize()
            }
            Button("New \(page.recordSingular)", systemImage: "plus") { editor = RecordEdit(record: nil) }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut("n", modifiers: [.command])
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    @ViewBuilder private var emptyState: some View {
        if query.isEmpty {
            ContentUnavailableView {
                Label("No \(page.recordPlural) yet", systemImage: page.symbol)
            } actions: {
                Button("Add \(page.recordSingular)") { editor = RecordEdit(record: nil) }
                    .buttonStyle(.borderedProminent)
            }
        } else {
            ContentUnavailableView.search(text: query)
        }
    }

    @ViewBuilder private func browser(_ records: [StudioRecord], selected: StudioRecord?) -> some View {
        if supportsGrid && grid {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 120), spacing: 10)], spacing: 10) {
                    ForEach(records) { record in
                        Button { selection = record.id } label: {
                            StudioRecordCard(page: page, record: record, selected: selected?.id == record.id)
                        }
                        .buttonStyle(.plain)
                        .contextMenu { rowActions(record) }
                    }
                }
                .padding(12)
            }
        } else {
            List(selection: Binding(get: { selected?.id }, set: { selection = $0 })) {
                ForEach(records) { record in
                    HStack(spacing: 10) {
                        RecordIcon(page: page, record: record, size: 31)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(record.displayName).font(.body.weight(.medium)).lineLimit(1)
                            Text(page.subtitle(for: record)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        if record.flag("pending") {
                            Image(systemName: "arrow.trianglehead.clockwise").foregroundStyle(.orange)
                                .accessibilityLabel("Pending sync")
                        }
                    }
                    .contextMenu { rowActions(record) }
                    .tag(record.id)
                }
            }
            .listStyle(.inset)
        }
    }

    @ViewBuilder private func rowActions(_ record: StudioRecord) -> some View {
        Button("Edit \(page.recordSingular)…", systemImage: "pencil") { editor = RecordEdit(record: record) }
            .disabled(record.flag("pending") || removing)
        Button("Delete…", systemImage: "trash", role: .destructive) { removal = record }
            .disabled(record.flag("pending") || removing)
    }

    private func remove(_ record: StudioRecord) async {
        guard !removing else { return }
        removing = true
        defer { removing = false }
        do { try await studio.save(collection: collection, record: record, fields: nil, deleting: true) }
        catch { errorMessage = error.localizedDescription }
    }
}

private struct RecordEdit: Identifiable {
    var id = UUID()
    let record: StudioRecord?
}

struct StudioFilamentInspection: View {
    let studio: StudioWorkspace
    let initial: StudioReelInspectionRequest
    let detailCamera: StudioReelViewportReference
    let reelCovered: Bool
    @Binding var canClose: Bool
    let close: () -> Void
    let activity: () -> Void
    let measureReel: (CGRect) -> Void
    let measureViewport: (CGRect) -> Void

    @State private var editing = false
    @State private var confirming = false
    @State private var deleting = false
    @State private var issue: String?
    @FocusState private var closeFocused: Bool

    private var record: StudioRecord {
        studio.records("filaments").first { $0.id == initial.id } ?? initial.record
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Button("Close", systemImage: "xmark", action: close)
                    .labelStyle(.iconOnly).keyboardShortcut(.cancelAction)
                    .disabled(deleting)
                    .focused($closeFocused)
            }
            .padding([.top, .horizontal], 13)
            if let issue {
                Label(issue, systemImage: "exclamationmark.circle")
                    .foregroundStyle(.orange).font(.callout).padding(.horizontal, 15)
            }
            StudioRecordDetail(page: .library, studio: studio, record: record, carrier: initial.carrier,
                               reelPose: initial.pose, reelCovered: reelCovered,
                               reelMotion: StudioReelPreviewMotion(reference: detailCamera, onInteraction: activity),
                               measureReel: measureReel, measureViewport: measureViewport) {
                activity()
                editing = true
            } remove: {
                activity()
                confirming = true
            }
        }
        .focusSection()
        .onAppear { closeFocused = true }
        .onChange(of: deleting) { _, running in canClose = !running }
        .sheet(isPresented: $editing) {
            StudioRecordEditor(page: .library, studio: studio, record: record)
        }
        .confirmationDialog("Delete \(record.displayName)?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Delete filament", role: .destructive) { Task { await delete() } }
        }
    }

    private func delete() async {
        guard !deleting else { return }
        deleting = true
        defer { deleting = false }
        do {
            try await studio.save(collection: "filaments", record: record, fields: nil, deleting: true)
            canClose = true
            close()
        } catch { issue = error.localizedDescription }
    }
}

private struct StudioRecordCard: View {
    let page: StudioPage
    let record: StudioRecord
    let selected: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack(alignment: .topTrailing) {
                RecordIcon(page: page, record: record, size: 55)
                    .frame(maxWidth: .infinity, minHeight: 74)
                    .background(.quaternary.opacity(0.42), in: RoundedRectangle(cornerRadius: 8))
                    .accessibilityHidden(true)
                if record.flag("pending") {
                    Image(systemName: "arrow.trianglehead.clockwise")
                        .font(.caption).foregroundStyle(.orange).padding(6)
                        .accessibilityLabel("Pending sync")
                }
            }
            Text(record.displayName).font(.subheadline.weight(.semibold)).lineLimit(1)
            Text(page.subtitle(for: record)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(selected ? Color.accentColor.opacity(0.13) : .clear, in: RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(
            selected ? Color.accentColor.opacity(0.7) : .secondary.opacity(0.22)
        ))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct RecordIcon: View {
    let page: StudioPage
    let record: StudioRecord
    let size: CGFloat

    var body: some View {
        switch page {
        case .library:
            let color = recordColor(record.text("color"))
            ZStack {
                Circle().fill(color.gradient)
                Circle().strokeBorder(.white.opacity(0.24), lineWidth: size * 0.07).padding(size * 0.11)
                Circle().fill(.background).overlay(Circle().strokeBorder(.black.opacity(0.3)))
                    .padding(size * 0.32)
            }
            .frame(width: size, height: size)
        case .palettes:
            HStack(spacing: 0) {
                let members = record.fields["members"]?.array?.compactMap(\.object) ?? []
                ForEach(Array(members.prefix(8).enumerated()), id: \.offset) { _, member in
                    Rectangle().fill(recordColor(member["color"]?.string ?? "").gradient)
                }
            }
            .frame(width: size, height: size * 0.68)
            .background(.quaternary)
            .clipShape(.rect(cornerRadius: 5))
        default:
            Image(systemName: page.symbol)
                .font(.system(size: size * 0.51, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: size, height: size)
                .background(.quaternary.opacity(0.7), in: RoundedRectangle(cornerRadius: 7))
        }
    }
}

private struct StudioRecordDetail: View {
    let page: StudioPage
    let studio: StudioWorkspace
    let record: StudioRecord
    let carrier: StudioFields?
    var reelPose: SIMD3<Float>? = nil
    var reelCovered = false
    var reelMotion = StudioReelPreviewMotion()
    var measureReel: ((CGRect) -> Void)? = nil
    var measureViewport: ((CGRect) -> Void)? = nil
    let edit: () -> Void
    let remove: () -> Void

    private var details: [(String, String)] { page.details(for: record) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                title
                preview
                if !details.isEmpty {
                    Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 9) {
                        ForEach(details, id: \.0) { name, value in
                            GridRow(alignment: .firstTextBaseline) {
                                Text(name).foregroundStyle(.secondary)
                                Text(value).textSelection(.enabled)
                            }
                        }
                    }
                    .font(.callout)
                }
                if !record.text("notes").isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Notes").font(.headline)
                        Text(record.text("notes")).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                }
                if page == .library, let recordID = record.recordID {
                    if let product = URL(string: record.text("url")), ["http", "https"].contains(product.scheme ?? "") {
                        Link(destination: product) { Label("Product reference", systemImage: "arrow.up.right") }
                    }
                    if studio.online, let api = studio.api, record.flag("has_photo") {
                        DisclosureGroup("Spool label photo") {
                            AsyncImage(url: api.endpoint("filaments/\(recordID)/photo")) { phase in
                                switch phase {
                                case .success(let image): image.resizable().scaledToFit().frame(maxHeight: 230)
                                case .failure: Text("Photo unavailable").foregroundStyle(.secondary)
                                default: ProgressView().controlSize(.small)
                                }
                            }
                            .padding(.top, 9)
                        }
                    }
                    StudioFilamentHistory(api: studio.online ? studio.api : nil, recordID: recordID)
                }
            }
            .padding(20)
            .frame(maxWidth: 760, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .onGeometryChange(for: CGRect.self) { proxy in
            proxy.frame(in: .named(StudioLibraryInspectionPortal.coordinateSpace))
        } action: { frame in measureViewport?(frame) }
    }

    private var title: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 5) {
                Text(record.displayName).font(.system(size: 25, weight: .semibold))
                    .textSelection(.enabled)
                Text(page.subtitle(for: record)).foregroundStyle(.secondary)
                if record.flag("pending") {
                    Label("Pending sync", systemImage: "arrow.trianglehead.clockwise")
                        .font(.caption).foregroundStyle(.orange)
                }
            }
            Spacer()
            Button("Edit", systemImage: "pencil") { edit() }
                .disabled(record.flag("pending"))
            Menu {
                Button("Delete \(page.recordSingular)…", systemImage: "trash", role: .destructive) { remove() }
            } label: {
                Image(systemName: "ellipsis.circle")
                    .accessibilityLabel("Record actions")
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(record.flag("pending"))
        }
    }

    @ViewBuilder private var preview: some View {
        switch page {
        case .library:
            StudioFilamentReel(record: record, profile: carrier, interactive: true, initialPose: reelPose, motion: reelMotion)
                .frame(height: 285)
                .opacity(reelCovered ? 0.001 : 1)
                .background(.quaternary.opacity(0.34), in: RoundedRectangle(cornerRadius: 16))
                .onGeometryChange(for: CGRect.self) { proxy in
                    proxy.frame(in: .named(StudioLibraryInspectionPortal.coordinateSpace))
                } action: { frame in measureReel?(frame) }
        case .palettes:
            StudioPaletteModelView(studio: studio, record: record)
        case .devices:
            StudioDeviceInventory(studio: studio, record: record)
        default:
            EmptyView()
        }
    }
}

private struct StudioPaletteModelView: View {
    let studio: StudioWorkspace
    let record: StudioRecord

    @State private var layout: String?
    @State private var preview: Data?
    @State private var errorMessage: String?
    @State private var saving = false

    private var members: [StudioFields] { record.fields["members"]?.array?.compactMap(\.object) ?? [] }
    private var selectedLayout: String { layout ?? (record.text("focus") == "Material" ? "pieces" : "chip") }
    private var request: StudioFields {
        ["layout": .string(selectedLayout), "parts": .array(members.map { $0["parts"] ?? .int(1) })]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Picker("Print layout", selection: Binding(get: { selectedLayout }, set: { layout = $0 })) {
                    Text("Joined chip").tag("chip")
                    Text("Separate pieces").tag("pieces")
                }
                .labelsHidden().pickerStyle(.segmented)
                Spacer()
                Button("Save 3MF", systemImage: "arrow.down.to.line") { Task { await export() } }
                    .disabled(!studio.online || record.recordID == nil || record.flag("pending") || saving)
            }
            Group {
                if let preview {
                    StudioSTLPreview(data: preview, colorHex: "#808080",
                                     partColors: members.map { $0["color"]?.string ?? "#808080" })
                } else {
                    RecordIcon(page: .palettes, record: record, size: 115)
                        .accessibilityLabel("Palette colors")
                }
            }
            .frame(maxWidth: .infinity, minHeight: 215, maxHeight: 215)
            .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 13))
            ForEach(Array(members.enumerated()), id: \.offset) { _, member in
                HStack(spacing: 9) {
                    Circle().fill(recordColor(member["color"]?.string ?? "")).frame(width: 12, height: 12)
                    Text(member["name"]?.string ?? "Filament")
                    if let role = member["role"]?.string, !role.isEmpty {
                        Text(role).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text("\(member["parts"]?.int ?? 1) parts").monospacedDigit().foregroundStyle(.secondary)
                }
                .font(.callout)
            }
            if let errorMessage { Text(errorMessage).font(.caption).foregroundStyle(.orange) }
        }
        .task(id: PaletteRequest(fields: request, origin: studio.online ? studio.api?.origin : nil)) {
            await render()
        }
    }

    private func render() async {
        preview = nil
        errorMessage = nil
        guard studio.online, let api = studio.api, members.count >= 2 else { return }
        do {
            let result = try await api.transfer("previews/palette", method: "POST", body: JSONEncoder().encode(request))
            try Task.checkCancellation()
            preview = result.data
        } catch where !Task.isCancelled {
            errorMessage = error.localizedDescription
        } catch {}
    }

    private func export() async {
        guard let api = studio.api, let id = record.recordID, let version = record.version else { return }
        saving = true
        defer { saving = false }
        errorMessage = nil
        do {
            let data: StudioFields = ["layout": .string(selectedLayout), "palette_id": .int(id), "version": .int(version)]
            let result = try await api.transfer("exports/palette", method: "POST", body: JSONEncoder().encode(data))
            let panel = NSSavePanel()
            panel.nameFieldStringValue = record.displayName.replacingOccurrences(of: "/", with: "-") + ".3mf"
            if await panel.begin() == .OK, let target = panel.url { try result.data.write(to: target, options: .atomic) }
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

private struct PaletteRequest: Equatable {
    let fields: StudioFields
    let origin: URL?
}

private struct StudioDeviceInventory: View {
    let studio: StudioWorkspace
    let record: StudioRecord

    @State private var status: StudioFields?

    private var slots: [String] {
        record.text("accessory") == "ams-2-pro" ? ["ams1", "ams2", "ams3", "ams4", "rear"] : ["rear"]
    }

    private var loadColors: [String: String] {
        let spools = studio.records("filaments")
        let assigned = record.fields["loads"]?.object ?? [:]
        var colors = assigned.compactMapValues { load in
            spools.first { $0.recordID == load.int && load.int != nil }?.fields["color"]?.string
        }
        guard let status, let connection = status["connection"]?.string,
              ["demo", "live"].contains(connection), let report = status["report"]?.object else { return colors }
        if report["first_ams_present"]?.bool == false {
            for slot in ["ams1", "ams2", "ams3", "ams4"] { colors.removeValue(forKey: slot) }
        }
        for (address, bay) in report["ams_slots"]?.object ?? [:] {
            guard address.hasPrefix("0:"), let index = Int(address.dropFirst(2)), (0...3).contains(index) else { continue }
            let slot = "ams\(index + 1)"
            let match = status["ams_matches"]?.object?[slot]?.object?["state"]?.string
            if bay == .null { colors.removeValue(forKey: slot) }
            else if match != "consistent" && match != "confirmed" || colors[slot] == nil {
                colors[slot] = bay.object?["color"]?.string ?? "#888888"
            }
        }
        return colors
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if studio.online, let origin = studio.api?.origin, record.text("model").localizedStandardContains("P1S")
                || record.text("model").localizedStandardContains("P2S") {
                StudioPrinterPreview(origin: origin, model: record.text("model"),
                                     accessory: record.text("accessory"), loads: loadColors)
                    .frame(height: 285)
                    .background(.quaternary.opacity(0.34), in: RoundedRectangle(cornerRadius: 16))
            }
            if record.recordID != nil {
                StudioPrinterControls(studio: studio, printer: record, status: $status)
            }
            Text("Recorded filament loads").font(.headline)
            ForEach(slots, id: \.self) { slot in
                let id = record.fields["loads"]?.object?[slot]?.int
                let filament = studio.records("filaments").first { $0.recordID == id && id != nil }
                HStack {
                    Text(slotLabel(slot)).foregroundStyle(.secondary)
                    Spacer()
                    if let filament {
                        Circle().fill(recordColor(filament.text("color"))).frame(width: 11, height: 11)
                        Text(filament.displayName)
                    } else {
                        Text("Empty").foregroundStyle(.tertiary)
                    }
                }
                .font(.callout)
            }
        }
    }
}

private struct StudioFilamentHistory: View {
    let api: StudioAPI?
    let recordID: Int

    @State private var prints: [StudioRecord] = []
    @State private var showForm = false
    @State private var entry = ""
    @State private var photo: String?
    @State private var preparingPhoto = false
    @State private var selectedPhoto: StudioRecord?
    @State private var printedOn = Date()
    @State private var saving = false
    @State private var errorMessage: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Print history").font(.headline)
                Spacer()
                Button("Log Print", systemImage: "plus") { showForm = true }.disabled(api == nil)
            }
            if prints.isEmpty {
                Text(api == nil ? "Connect to view print history." : "No prints recorded.").foregroundStyle(.secondary)
            }
            ForEach(prints) { entry in
                HStack {
                    Text(entry.displayName)
                    Spacer()
                    if api != nil && entry.flag("has_photo") {
                        Button("View print photo", systemImage: "photo") { selectedPhoto = entry }
                            .labelStyle(.iconOnly).buttonStyle(.borderless)
                    }
                    Text(entry.text("printed_on")).foregroundStyle(.secondary).monospacedDigit()
                }
            }
            if let errorMessage, !showForm { Text(errorMessage).foregroundStyle(.orange) }
        }
        .font(.callout)
        .task(id: api?.origin) { await load() }
        .sheet(isPresented: $showForm) {
            VStack(alignment: .leading, spacing: 13) {
                Text("Log Print").font(.title2.bold())
                TextField("Print name", text: $entry)
                DatePicker("Printed on", selection: $printedOn, displayedComponents: [.date])
                StudioPrintPhotoIntake(photo: $photo, preparing: $preparingPhoto)
                if let errorMessage { Text(errorMessage).foregroundStyle(.orange) }
                HStack {
                    Spacer()
                    Button("Cancel", role: .cancel) { showForm = false }.keyboardShortcut(.cancelAction)
                    Button("Save") { Task { await add() } }
                        .keyboardShortcut(.defaultAction)
                        .disabled(entry.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || saving || preparingPhoto)
                }
            }
            .padding(20).frame(width: 380)
        }
        .sheet(item: $selectedPhoto) { entry in
            if let api, let id = entry.recordID {
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text(entry.displayName).font(.headline)
                        Spacer()
                        Button("Close") { selectedPhoto = nil }.keyboardShortcut(.cancelAction)
                    }
                    AsyncImage(url: api.endpoint("filaments/\(recordID)/prints/\(id)/photo")) { phase in
                        switch phase {
                        case .success(let image): image.resizable().scaledToFit()
                        case .failure: ContentUnavailableView("Photo unavailable", systemImage: "photo")
                        default: ProgressView()
                        }
                    }
                    .frame(width: 480, height: 380)
                }
                .padding(16)
            }
        }
    }

    private func load() async {
        guard let api else { return }
        do { prints = try await api.read("filaments/\(recordID)/prints") }
        catch where !Task.isCancelled { errorMessage = error.localizedDescription }
        catch {}
    }

    private func add() async {
        guard let api else { return }
        saving = true
        defer { saving = false }
        do {
            let formatter = DateFormatter()
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyy-MM-dd"
            var value = ["name": entry, "printed_on": formatter.string(from: printedOn)]
            if let photo { value["photo"] = photo }
            let _: StudioRecord = try await api.write("filaments/\(recordID)/prints", method: "POST", body: value)
            entry = ""
            photo = nil
            errorMessage = nil
            showForm = false
            await load()
        } catch { errorMessage = error.localizedDescription }
    }
}

private struct StudioRecordEditor: View {
    let page: StudioPage
    let studio: StudioWorkspace
    let record: StudioRecord?

    @Environment(\.dismiss) private var dismiss
    @State private var draft: RecordDraft
    @State private var errorMessage: String?
    @State private var saving = false
    @State private var labelPhoto: String?
    @State private var preparingPhoto = false
    @State private var changedPhoto = false
    @State private var installedPresets: [String: [String]] = [:]

    init(page: StudioPage, studio: StudioWorkspace, record: StudioRecord?) {
        self.page = page
        self.studio = studio
        self.record = record
        _draft = State(initialValue: RecordDraft(page: page, record: record))
    }

    private var filaments: [StudioRecord] { studio.records("filaments").filter { $0.recordID != nil } }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(record == nil ? "New \(page.recordSingular)" : "Edit \(page.recordSingular)")
                .font(.title2.weight(.semibold)).padding(18)
            Divider()
            Form {
                Section {
                    field("Name", "name")
                    mainFields
                    TextField("Notes", text: text("notes"), axis: .vertical).lineLimit(3...5)
                }
                if page == .palettes { paletteEditor }
                if page == .devices { loadsEditor }
                if page == .preferences && draft.hasProfile { profileEditor }
                if page == .library {
                    Section("Spool label") {
                        StudioLabelIntake(photo: Binding(get: { labelPhoto }, set: {
                            labelPhoto = $0
                            changedPhoto = true
                        }), barcode: text("code"), preparing: $preparingPhoto)
                        if record?.flag("has_photo") == true && labelPhoto == nil && !changedPhoto {
                            Button("Remove saved label photo", role: .destructive) { changedPhoto = true }
                        }
                    }
                }
            }
            .formStyle(.grouped)
            Divider()
            VStack(alignment: .leading, spacing: 9) {
                if let errorMessage {
                    Label(errorMessage, systemImage: "exclamationmark.circle")
                        .font(.callout).foregroundStyle(.orange)
                }
                HStack {
                    Spacer()
                    Button(studio.conflict == nil ? "Cancel" : "Close", role: .cancel) { dismiss() }
                        .keyboardShortcut(.cancelAction)
                    Button("Save") { Task { await save() } }.keyboardShortcut(.defaultAction)
                        .buttonStyle(.borderedProminent)
                        .disabled(saving || preparingPhoto || conflictBelongsToRecord)
                }
            }
            .padding(14)
        }
        .frame(width: page == .palettes ? 610 : 520, height: 522)
        .interactiveDismissDisabled(saving)
        .task {
            guard studio.online, let api = studio.api else { return }
            if page == .library, record?.flag("has_photo") == true, let id = record?.recordID {
                do {
                    let reply = try await api.transfer("filaments/\(id)/photo")
                    guard !Task.isCancelled, !changedPhoto else { return }
                    labelPhoto = "data:image/jpeg;base64," + reply.data.base64EncodedString()
                } catch {}
            } else if page == .preferences {
                do {
                    let reply: StudioFields = try await api.read("process-presets")
                    try Task.checkCancellation()
                    installedPresets = reply["machines"]?.object?.compactMapValues { item in
                        item.array?.compactMap(\.string)
                    } ?? [:]
                } catch {}
            }
        }
    }

    @ViewBuilder private var mainFields: some View {
        switch page {
        case .library:
            field("Material", "material", prompt: "PLA, PETG, TPU…")
            field("Brand", "brand")
            field("Finish", "finish")
            ColorPicker("Filament color", selection: Binding(
                get: { recordColor(draft.text["color"] ?? "") },
                set: { draft.text["color"] = colorHex($0) }
            ), supportsOpacity: false)
            TextField("Remaining (g)", text: $draft.quantity, prompt: Text("Leave blank if unknown"))
            TextField("Diameter (mm)", text: text("diameter_mm"), prompt: Text("1.75"))
            field("Storage location", "location")
            field("Product code", "code")
            field("Product URL", "url", prompt: "https://")
            Toggle("Swatch printed", isOn: $draft.swatched)
        case .parts:
            field("Part type", "category", prompt: "Screws, bearings, inserts…")
            field("Specification", "specification", prompt: "M3 × 8 mm")
            field("Material", "material")
            field("Kit", "kit")
            field("Location", "location")
            TextField("Quantity", text: $draft.quantity, prompt: Text("Leave blank if uncounted"))
        case .palettes:
            picker("Palette type", "focus", ["Color", "Material", "Color & material"])
        case .devices:
            field("Printer model", "model", prompt: "P1S or P2S")
            Picker("Feeder", selection: text("accessory")) {
                Text("Standalone").tag("")
                Text("AMS 2 Pro").tag("ams-2-pro")
            }
            picker("Recorded status", "status", ["Ready", "Printing", "Paused", "Maintenance", "Offline"])
            field("Location", "location")
            field("Last used", "last_used", prompt: "YYYY-MM-DD")
        case .preferences:
            field("Material scope", "material", prompt: "All materials")
            Toggle("Include a print profile", isOn: $draft.hasProfile)
            if !draft.hasProfile {
                picker("Category", "category", ["Slicer", "Supports", "Material", "Other"])
                field("Printer scope", "printer", prompt: "All printers")
            }
        default:
            EmptyView()
        }
    }

    private var paletteEditor: some View {
        Section("Filaments in print order") {
            if draft.members.isEmpty { Text("Add at least two library filaments.").foregroundStyle(.secondary) }
            ForEach(draft.members.indices, id: \.self) { index in
                HStack {
                    Picker("Filament", selection: $draft.members[index].id) {
                        Text("Choose filament").tag(0)
                        ForEach(filaments) { filament in
                            Text(filament.displayName).tag(filament.recordID ?? 0)
                        }
                    }
                    .labelsHidden()
                    .frame(minWidth: 155)
                    TextField("Role", text: $draft.members[index].role)
                    TextField("Parts", text: $draft.members[index].parts).frame(width: 42)
                    Button("Move up", systemImage: "chevron.up") { draft.members.swapAt(index, index - 1) }
                        .labelStyle(.iconOnly).disabled(index == 0)
                    Button("Move down", systemImage: "chevron.down") { draft.members.swapAt(index, index + 1) }
                        .labelStyle(.iconOnly).disabled(index == draft.members.count - 1)
                    Button("Remove filament", systemImage: "minus.circle", role: .destructive) {
                        draft.members.remove(at: index)
                    }
                    .labelStyle(.iconOnly)
                }
            }
            Button("Add filament", systemImage: "plus") {
                let used = Set(draft.members.map(\.id))
                let firstAvailable = filaments.compactMap(\.recordID).first { !used.contains($0) } ?? 0
                draft.members.append(RecordDraft.Member(id: firstAvailable))
            }
            .disabled(draft.members.count >= min(filaments.count, 32))
        }
    }

    private var loadsEditor: some View {
        Section("Filament loads") {
            let slots = draft.text["accessory"] == "ams-2-pro" ? ["ams1", "ams2", "ams3", "ams4", "rear"] : ["rear"]
            ForEach(slots, id: \.self) { slot in
                Picker(slotLabel(slot), selection: Binding(
                    get: { draft.loads[slot] ?? 0 }, set: { draft.loads[slot] = $0 }
                )) {
                    Text("Empty").tag(0)
                    ForEach(filaments) { filament in
                        Text(filament.displayName).tag(filament.recordID ?? 0)
                    }
                }
            }
        }
    }

    private var profileEditor: some View {
        Section("Print profile") {
            picker("Bambu model", "profile_machine", ["P1S", "P2S"])
            field("Process preset", "profile_preset", prompt: "Exact installed preset name")
            if let names = installedPresets[draft.text["profile_machine"] ?? ""], !names.isEmpty {
                Menu("Choose installed preset") {
                    ForEach(names, id: \.self) { name in
                        Button(name) { draft.text["profile_preset"] = name }
                    }
                }
            }
            picker("Build plate", "profile_plate", ["Textured PEI Plate", "High Temp Plate", "Cool Plate",
                                                   "Engineering Plate", "Cool Plate SuperTack"])
            field("Layer height (mm)", "profile_height", prompt: "Use preset")
            Picker("Supports", selection: text("profile_supports")) {
                Text("Use preset").tag("preset")
                Text("Off").tag("off")
                Text("Normal").tag("normal")
                Text("Tree").tag("tree")
            }
        }
    }

    private func text(_ name: String) -> Binding<String> {
        Binding(get: { draft.text[name] ?? "" }, set: { draft.text[name] = $0 })
    }

    private var conflictBelongsToRecord: Bool {
        guard let conflict = studio.conflict, let recordID = record?.recordID else { return false }
        return conflict.collection == page.collection && conflict.recordID == recordID
    }

    private func field(_ title: String, _ name: String, prompt: String? = nil) -> some View {
        TextField(title, text: text(name), prompt: prompt.map(Text.init))
    }

    private func picker(_ title: String, _ name: String, _ options: [String]) -> some View {
        Picker(title, selection: text(name)) {
            ForEach(options, id: \.self) { value in Text(value).tag(value) }
        }
    }

    private func save() async {
        guard let collection = page.collection else { return }
        saving = true
        defer { saving = false }
        do {
            var fields = try draft.fields(for: page)
            if changedPhoto { fields["photo"] = labelPhoto.map(StudioValue.string) ?? .null }
            try await studio.save(collection: collection, record: record, fields: fields)
            dismiss()
        } catch {
            errorMessage = conflictBelongsToRecord
                ? error.localizedDescription + " Close this editor to review the pending change from the toolbar."
                : error.localizedDescription
        }
    }
}

private struct RecordDraft {
    struct Member {
        var id: Int
        var role = ""
        var parts = "1"
    }

    var text: [String: String]
    var quantity: String
    var swatched: Bool
    var members: [Member]
    var loads: [String: Int]
    var hasProfile: Bool
    let originalProfile: Bool

    init(page: StudioPage, record: StudioRecord?) {
        text = record?.fields.compactMapValues(\.string) ?? [:]
        let key = page == .parts ? "quantity" : "grams"
        quantity = record?.fields[key]?.int.map(String.init) ?? ""
        swatched = record?.flag("swatched") ?? false
        members = (record?.fields["members"]?.array ?? []).compactMap { value in
            guard let fields = value.object, let id = fields["spool_id"]?.int else { return nil }
            return Member(id: id, role: fields["role"]?.string ?? "", parts: String(fields["parts"]?.int ?? 1))
        }
        loads = record?.fields["loads"]?.object?.compactMapValues(\.int) ?? [:]
        let profile = record?.fields["print_profile"]?.object
        hasProfile = profile != nil
        originalProfile = hasProfile
        text["focus"] = text["focus"] ?? "Color"
        text["status"] = text["status"].flatMap { $0.isEmpty ? nil : $0 } ?? "Ready"
        text["category"] = text["category"] ?? (page == .preferences ? "Slicer" : "")
        text["diameter_mm"] = record?.fields["diameter_mm"]?.number.map { $0.formatted(.number.locale(Locale(identifier: "en_US_POSIX"))) } ?? ""
        text["profile_machine"] = profile?["machine"]?.string ?? "P1S"
        text["profile_preset"] = profile?["preset"]?.string ?? ""
        text["profile_plate"] = profile?["plate"]?.string ?? "Textured PEI Plate"
        text["profile_height"] = profile?["layer_height"]?.number.map(String.init(describing:)) ?? ""
        text["profile_supports"] = profile?["supports"]?.string ?? "preset"
    }

    func fields(for page: StudioPage) throws -> StudioFields {
        let values = text.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        let names: [String]
        switch page {
        case .library: names = ["material", "brand", "finish", "color", "location", "code", "url"]
        case .parts: names = ["category", "specification", "material", "kit", "location"]
        case .palettes: names = ["focus"]
        case .devices: names = ["model", "accessory", "location", "status", "last_used"]
        case .preferences: names = ["category", "material", "printer"]
        default: names = []
        }
        let cleaned = ["name", "notes"] + names
        var result: StudioFields = [:]
        for key in cleaned {
            let value = values[key] ?? ""
            let limit = ["notes", "url"].contains(key) ? 2000 : 120
            try require(value.count <= limit, "\(key.capitalized) must be \(limit) characters or fewer.")
            result[key] = .string(value)
        }
        try require(!values["name", default: ""].isEmpty, "Enter a name.")
        let quantity = quantity.trimmingCharacters(in: .whitespacesAndNewlines)
        switch page {
        case .library:
            try require(!values["material", default: ""].isEmpty, "Enter a filament material.")
            if let url = values["url"], !url.isEmpty {
                let parts = URLComponents(string: url)
                try require(["http", "https"].contains(parts?.scheme ?? "") && parts?.host?.isEmpty == false
                            && parts?.user == nil && parts?.password == nil,
                            "Enter a product URL beginning with https:// or http://.")
            }
            result["grams"] = try number(quantity, max: 100_000, message: "Enter 0–100,000 whole grams, or leave the amount blank.")
            result["swatched"] = .bool(swatched)
            if let diameter = values["diameter_mm"], !diameter.isEmpty {
                guard let value = Double(diameter), (0.5...5).contains(value) else {
                    throw RecordValidationError(message: "Enter a strand diameter between 0.5 and 5 mm.")
                }
                result["diameter_mm"] = .double(value)
            } else {
                result["diameter_mm"] = .null
            }
        case .parts:
            result["quantity"] = try number(quantity, max: (1 << 53) - 1, message: "Enter a nonnegative whole quantity, or leave the count blank.")
        case .palettes:
            let ids = Set(members.map(\.id))
            try require((2...32).contains(ids.count) && !ids.contains(0) && ids.count == members.count,
                        "Choose between 2 and 32 different library filaments.")
            result["members"] = .array(try members.map { member in
                guard let parts = Int(member.parts), (1...99).contains(parts) else {
                    throw RecordValidationError(message: "Relative parts must be whole numbers from 1 to 99.")
                }
                try require(member.role.count <= 120, "A filament role must be 120 characters or fewer.")
                return .object(["spool_id": .int(member.id), "role": .string(member.role), "parts": .int(parts)])
            })
        case .devices:
            try require(!values["model", default: ""].isEmpty, "Enter the printer model.")
            let slots = values["accessory"] == "ams-2-pro" ? ["ams1", "ams2", "ams3", "ams4", "rear"] : ["rear"]
            result["loads"] = .object(loads.filter { slots.contains($0.key) && $0.value != 0 }.mapValues(StudioValue.int))
        case .preferences:
            if hasProfile {
                let preset = values["profile_preset", default: ""]
                try require(!preset.isEmpty && preset.count <= 120 && !preset.contains("/") && !preset.contains("\\"),
                            "Enter the exact Bambu process preset name.")
                let height = values["profile_height", default: ""]
                var profile: StudioFields = ["machine": .string(values["profile_machine", default: "P1S"]),
                                             "preset": .string(preset),
                                             "plate": .string(values["profile_plate", default: "Textured PEI Plate"]),
                                             "supports": .string(values["profile_supports", default: "preset"])]
                if !height.isEmpty {
                    guard let number = Double(height), (0.05...0.32).contains(number) else {
                        throw RecordValidationError(message: "Enter a layer height between 0.05 and 0.32 mm, or use the preset.")
                    }
                    profile["layer_height"] = .double(number)
                }
                result["print_profile"] = .object(profile)
                result["category"] = .string("Slicer")
                result["printer"] = profile["machine"]
            } else {
                try require(!values["notes", default: ""].isEmpty, "Enter the preference notes.")
                if originalProfile { result["print_profile"] = .null }
            }
        default:
            break
        }
        return result
    }

    private func require(_ valid: Bool, _ message: String) throws {
        guard valid else { throw RecordValidationError(message: message) }
    }

    private func number(_ input: String, max: Int, message: String) throws -> StudioValue {
        guard !input.isEmpty else { return .null }
        guard let count = Int(input), (0...max).contains(count) else {
            throw RecordValidationError(message: message)
        }
        return .int(count)
    }
}

private struct RecordValidationError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

private extension StudioRecord {
    var displayName: String { title.isEmpty ? "Untitled" : title }
    var reference: String { recordID.map { String(format: "F-%04lld", Int64($0)) } ?? "" }
    var quantityLabel: String {
        guard let count = fields["quantity"]?.int else { return "Uncounted" }
        return count == 0 ? "Out of stock" : "\(count.formatted()) on hand"
    }
}

private extension StudioPage {
    var recordSingular: String {
        switch self {
        case .library: "Filament"
        case .parts: "Part"
        case .palettes: "Palette"
        case .devices: "Device"
        case .preferences: "Preference"
        default: "Record"
        }
    }

    var recordPlural: String { self == .library ? "filaments" : recordSingular.lowercased() + "s" }

    func subtitle(for record: StudioRecord) -> String {
        let parts: [String]
        switch self {
        case .library: parts = [record.text("brand"), record.text("material"), record.text("finish")]
        case .parts: parts = [record.text("specification"), record.quantityLabel]
        case .palettes: parts = [record.text("focus")]
        case .devices: parts = [record.text("model"), record.text("location")]
        case .preferences: parts = [record.text("category"), record.text("material"), record.text("printer")]
        default: parts = []
        }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    func details(for record: StudioRecord) -> [(String, String)] {
        let values: [(String, String)]
        switch self {
        case .library:
            let diameter = record.fields["diameter_mm"]?.number.map { "\($0.formatted()) mm" } ?? ""
            let amount = record.fields["grams"]?.int.map { "\($0.formatted()) g" } ?? "Unknown"
            values = [("Filament ID", record.reference), ("Remaining", amount), ("Diameter", diameter),
                      ("Stored in", record.text("location")), ("Product code", record.text("code")),
                      ("Swatch", record.flag("swatched") ? "Printed" : "To print")]
        case .parts:
            values = [("Part type", record.text("category")), ("Material", record.text("material")),
                      ("Kit", record.text("kit")), ("Location", record.text("location"))]
        case .devices:
            values = [("Feeder", record.text("accessory") == "ams-2-pro" ? "AMS 2 Pro" : "Standalone"),
                      ("Recorded status", record.text("status")), ("Last used", record.text("last_used"))]
        case .preferences:
            let profile = record.fields["print_profile"]?.object ?? [:]
            values = [("Material scope", record.text("material").isEmpty ? "All materials" : record.text("material")),
                      ("Printer scope", record.text("printer").isEmpty ? "All printers" : record.text("printer")),
                      ("Printer model", profile["machine"]?.string ?? ""), ("Process preset", profile["preset"]?.string ?? ""),
                      ("Build plate", profile["plate"]?.string ?? "")]
        default:
            values = []
        }
        return values.filter { !$0.1.isEmpty }
    }
}

private func slotLabel(_ slot: String) -> String {
    slot == "rear" ? "Rear spool" : "AMS bay " + String(slot.suffix(1))
}

private func recordColor(_ hex: String) -> Color {
    let value = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x84888D
    return Color(red: Double((value >> 16) & 255) / 255, green: Double((value >> 8) & 255) / 255,
                 blue: Double(value & 255) / 255)
}

private func colorHex(_ color: Color) -> String {
    guard let rgb = NSColor(color).usingColorSpace(.sRGB) else { return "#84888D" }
    let components = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent]
        .map { Int((min(1, max(0, $0)) * 255).rounded()) }
    return String(format: "#%02X%02X%02X", components[0], components[1], components[2])
}
