import PhotosUI
import SwiftUI
import UIKit

enum PhoneFilamentMode: String, CaseIterable, Identifiable {
    case spool = "Spool", swatch = "Swatch", label = "Label"
    var id: String { rawValue }
}

struct PhoneFilamentDetail: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let row: StudioRecord
    @State private var mode: PhoneFilamentMode
    @State private var editing = false
    @State private var assigning = false
    @State private var logging = false
    @State private var removing = false
    @State private var removingPrint: StudioRecord?
    @State private var swatch: Data?
    @State private var fullPhoto: PhonePrintPhoto?
    @State private var issue: String?
    @State private var previewIssue: String?
    @State private var historyIssue: String?

    init(row: StudioRecord, initialMode: PhoneFilamentMode = .spool) {
        self.row = row
        _mode = State(initialValue: initialMode)
    }

    private var record: StudioRecord { studio.records("filaments").first { $0.id == row.id } ?? row }
    private var sections: [PhoneFilamentMode] { record.flag("has_photo") ? [.spool, .swatch, .label] : [.spool, .swatch] }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                PhoneHeading(title: record.title, detail: [record.text("material"), record.text("brand"), record.text("finish")]
                    .filter { !$0.isEmpty }.joined(separator: " · "))
                Picker("Preview", selection: $mode) { ForEach(sections) { Text($0.rawValue).tag($0) } }
                    .pickerStyle(.segmented)
                preview
                    .frame(height: 285)
                    .frame(maxWidth: .infinity)
                    .background(PhoneColor.filament(record.text("color")).opacity(0.14).gradient, in: RoundedRectangle(cornerRadius: 25))
                    .clipShape(RoundedRectangle(cornerRadius: 25))
                facts
                if !record.text("notes").isEmpty { Text(record.text("notes")).font(.body).textSelection(.enabled) }
                Button("Load filament", systemImage: "printer") { assigning = true }
                    .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill)
                    .disabled(record.recordID == nil || studio.opening || (!studio.online && studio.studioID == nil))
                if let id = record.recordID {
                    let locations = StudioFilamentLoad.locations(for: id, printers: studio.records("devices"))
                    if !locations.isEmpty {
                        LabeledContent("Recorded loads") {
                            Text(locations.joined(separator: "\n")).multilineTextAlignment(.trailing)
                        }
                        .font(.subheadline)
                    }
                }
                Button("Open Swatch bench", systemImage: "square.stack.3d.up") {
                    studio.requestedBenchSpool = record.id
                    StudioShortcutRoute.bench.request()
                }
                .buttonStyle(.bordered).disabled(record.recordID == nil)
                history
                if let issue { PhoneProblem(message: issue) }
            }.padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Filament").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu("Filament actions", systemImage: "ellipsis.circle") {
                    Button("Edit filament", systemImage: "pencil") { editing = true }.disabled(record.flag("pending"))
                    Button("Delete filament", systemImage: "trash", role: .destructive) { removing = true }.disabled(record.flag("pending"))
                }
            }
        }
        .sheet(isPresented: $editing) { PhoneFilamentEditor(record: record) }
        .sheet(isPresented: $assigning) { PhoneFilamentAssignment(filament: record) }
        .sheet(isPresented: $logging) { PhonePrintLog(filament: record) }
        .sheet(item: $fullPhoto) { photo in
            NavigationStack { studioPhoto(photo.resource).navigationTitle(photo.title).navigationBarTitleDisplayMode(.inline) }
        }
        .confirmationDialog("Delete \(record.title)?", isPresented: $removing, titleVisibility: .visible) {
            Button("Delete filament", role: .destructive) {
                Task {
                    do { try await studio.save(collection: "filaments", record: record, fields: nil, deleting: true); dismiss() }
                    catch { issue = error.localizedDescription }
                }
            }
        }
        .alert("Remove this print?", isPresented: Binding(get: { removingPrint != nil }, set: { if !$0 { removingPrint = nil } }), presenting: removingPrint) { item in
            Button("Remove", role: .destructive) { removePrint(item) }
            Button("Cancel", role: .cancel) {}
        }
        .task(id: PreviewRequest(mode: mode, connection: studio.connectionID, online: studio.online,
                                 filamentVersion: record.version, styleVersion: studio.swatchStyle["version"]?.int)) {
            await loadPreview()
        }
        .task(id: HistoryRequest(filament: record.recordID, connection: studio.connectionID, online: studio.online)) {
            await loadPrints()
        }
        .refreshable {
            await studio.refresh(force: true)
            await loadPrints()
        }
    }

    @ViewBuilder private var preview: some View {
        switch mode {
        case .spool: PhoneReel(row: record)
        case .swatch:
            if let swatch {
                let accent = studio.swatchStyle["text_filament"]?.int.flatMap { id in
                    studio.records("filaments").first { $0.recordID == id }?.text("color")
                }
                StudioSTLPreview(data: swatch, colorHex: record.text("color"), partColors: [record.text("color"), accent].compactMap { $0 })
            } else if let previewIssue { ContentUnavailableView("Swatch unavailable", systemImage: "cube", description: Text(previewIssue)) }
            else { ProgressView("Preparing swatch") }
        case .label:
            if let id = record.recordID { studioPhoto("filaments/\(id)/photo", revision: record.version) }
        }
    }

    private var facts: some View {
        VStack(alignment: .leading, spacing: 9) {
            if let id = record.recordID { LabeledContent("Reference", value: String(format: "F-%04lld", Int64(id))) }
            if let amount = record.fields["grams"]?.int { LabeledContent("Remaining", value: amount.formatted() + " g") }
            if let size = record.fields["diameter_mm"]?.number { LabeledContent("Strand", value: size.formatted() + " mm") }
            if !record.text("location").isEmpty { LabeledContent("Storage", value: record.text("location")) }
            if !record.text("code").isEmpty { LabeledContent("Product code", value: record.text("code")).textSelection(.enabled) }
            if let package = studio.profile(record.text("profile_id"))?["name"]?.string { LabeledContent("Package", value: package) }
            if let url = URL(string: record.text("url")), ["http", "https"].contains(url.scheme ?? "") {
                Link("Product page", destination: url)
            }
        }
        .font(.subheadline)
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 17))
    }

    private var history: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Print history").font(.headline)
                Spacer()
                Button("Log a print", systemImage: "plus") { logging = true }
                    .disabled(!studio.online || record.recordID == nil)
            }
            if let filament = record.recordID {
                if let entries = studio.printHistory(for: filament) {
                    if entries.isEmpty { Text("No prints logged yet.").font(.subheadline).foregroundStyle(.secondary) }
                    ForEach(entries) { entry in printHistoryRow(entry, filament: filament) }
                } else if historyIssue == nil {
                    Text(studio.online ? "Loading print history…" : "Print history unavailable offline.")
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                if let historyIssue { PhoneProblem(message: historyIssue) }
            }
        }
    }

    private func printHistoryRow(_ entry: StudioRecord, filament: Int) -> some View {
        VStack(spacing: 10) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry.title)
                    Text(entry.text("printed_on")).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if entry.flag("has_photo"), let id = entry.recordID {
                    Button("Print photo", systemImage: "photo") {
                        fullPhoto = PhonePrintPhoto(title: entry.title, resource: "filaments/\(filament)/prints/\(id)/photo")
                    }.labelStyle(.iconOnly)
                }
                Button("Remove \(entry.title)", systemImage: "trash", role: .destructive) { removingPrint = entry }
                    .labelStyle(.iconOnly).disabled(!studio.online)
            }.frame(minHeight: 44)
            Divider()
        }
    }

    private func studioPhoto(_ resource: String, revision: Int? = nil) -> some View {
        PhoneStudioPhoto(resource: resource, revision: revision) { phase in
            switch phase {
            case .success(let image): image.resizable().scaledToFit().padding(8)
            case .failure: ContentUnavailableView("Photo unavailable", systemImage: "photo")
            case .empty:
                if studio.online { ProgressView() }
                else { ContentUnavailableView("Photo unavailable offline", systemImage: "photo") }
            @unknown default: EmptyView()
            }
        }
    }

    private struct PreviewRequest: Equatable {
        let mode: PhoneFilamentMode
        let connection: UUID
        let online: Bool
        let filamentVersion: Int?
        let styleVersion: Int?
    }

    private struct HistoryRequest: Equatable {
        let filament: Int?
        let connection: UUID
        let online: Bool
    }

    private func loadPreview() async {
        guard mode == .swatch else { return }
        previewIssue = nil
        guard studio.online, let api = studio.api, let id = record.recordID else {
            previewIssue = "Connect to prepare a print preview."
            return
        }
        var fields: StudioFields = ["filament_id": .int(id)]
        fields["house_version"] = studio.swatchStyle["version"]
        do {
            let response = try await api.transfer("previews/swatch", method: "POST", body: JSONEncoder().encode(fields))
            if !Task.isCancelled { swatch = response.data }
        } catch where !Task.isCancelled { previewIssue = error.localizedDescription }
        catch {}
    }

    private func loadPrints() async {
        historyIssue = nil
        guard studio.online, let id = record.recordID else { return }
        do { try await studio.refreshPrintHistory(for: id) }
        catch where !Task.isCancelled { historyIssue = error.localizedDescription }
        catch {}
    }

    private func removePrint(_ entry: StudioRecord) {
        guard let id = record.recordID, let printID = entry.recordID else { return }
        Task {
            do { try await studio.removePrint(printID, from: id) }
            catch { issue = error.localizedDescription }
        }
    }
}

private struct PhonePrintPhoto: Identifiable {
    let title: String
    let resource: String
    var id: String { resource }
}

private struct PhonePrintLog: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let filament: StudioRecord
    @State private var name = ""
    @State private var date = Date.now
    @State private var photo: String?
    @State private var issue: String?
    @State private var saving = false
    @State private var attempt = StudioObservationAttempt()
    @State private var requiresHistoryReview = false

    var body: some View {
        NavigationStack {
            Form {
                TextField("Project name", text: $name)
                DatePicker("Printed on", selection: $date, displayedComponents: .date)
                PhonePhotoInput(title: "Print photo", photo: $photo)
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle("Log a print").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }
                        .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || saving ||
                                  !studio.online || requiresHistoryReview)
                }
            }
        }
    }

    private func save() async {
        guard !saving, !requiresHistoryReview, let id = filament.recordID else { return }
        let connection = studio.connectionID
        saving = true
        defer { saving = false }
        let displayed = date.formatted(Date.ISO8601FormatStyle(timeZone: .current).year().month().day().dateSeparator(.dash))
        var values: StudioFields = ["name": .string(name), "printed_on": .string(displayed)]
        if let photo { values["photo"] = .string(photo) }
        let operation = attempt.operation(for: values, studio: studio.studioID ?? studio.selectedAddress)
        do {
            try await studio.logPrint(for: id, fields: values, operation: operation, connectionID: connection)
            dismiss()
        } catch {
            if case StudioObservationIssue.unconfirmed(false) = error { requiresHistoryReview = true }
            issue = error.localizedDescription
        }
    }
}

struct PhoneFilamentLoadMenu: ViewModifier {
    @Environment(PhoneStudio.self) private var studio
    let filament: StudioRecord
    @State private var presenting = false

    func body(content: Content) -> some View {
        content.contextMenu {
            Button("Load filament", systemImage: "printer") { presenting = true }
                .disabled(filament.recordID == nil || studio.opening || (!studio.online && studio.studioID == nil))
        }
        .sheet(isPresented: $presenting) { PhoneFilamentAssignment(filament: filament) }
    }
}

private struct PhoneFilamentAssignment: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let filament: StudioRecord
    @State private var printer: String?
    @State private var selection: StudioFilamentLoad?
    @State private var connection: UUID?
    @State private var addingPrinter = false
    @State private var issue: String?
    @State private var busy = false

    private var printers: [StudioRecord] { studio.records("devices").filter { $0.recordID != nil && $0.version != nil } }
    private var device: StudioRecord? { printers.first { $0.id == printer } }
    private var canEdit: Bool { connection == studio.connectionID && !studio.opening && (studio.online || studio.studioID != nil) }
    private var readyToRecord: Bool {
        guard canEdit, let selection, let device, let id = filament.recordID else { return false }
        return !busy && selection.matches(device) && studio.records("filaments").contains { $0.recordID == id }
    }

    var body: some View {
        NavigationStack {
            Form {
                Text(filament.title).font(.headline)
                if printers.isEmpty {
                    if studio.records("devices").contains(where: { $0.flag("pending") }) {
                        Text("The new printer’s slots will be available after it syncs.")
                            .foregroundStyle(.secondary)
                    }
                    Button("Add printer", systemImage: "plus") { addingPrinter = true }.disabled(!canEdit)
                } else {
                    Picker("Printer", selection: $printer) {
                        ForEach(printers) { Text($0.title).tag(Optional($0.id)) }
                    }
                    .disabled(busy)
                    if let device { slotChoices(for: device) }
                }
                if let issue {
                    PhoneProblem(message: issue)
                } else if let selection, let device, !selection.matches(device) {
                    PhoneProblem(message: "The printer’s loads changed. Review the slot again.")
                }
            }
            .navigationTitle("Load filament").navigationBarTitleDisplayMode(.inline)
            .onAppear { if connection == nil { connection = studio.connectionID } }
            .onChange(of: printers.map(\.id), initial: true) { _, ids in
                if printer.map(ids.contains) != true { printer = ids.first }
            }
            .onChange(of: printer) { selection = nil; issue = nil }
            .sheet(isPresented: $addingPrinter) { PhonePrinterEditor(original: nil) }
            .interactiveDismissDisabled(busy)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(selection?.occupant == nil ? "Record load" : "Replace load", action: load).disabled(!readyToRecord)
                }
            }
        }
    }

    private func slotChoices(for device: StudioRecord) -> some View {
        Section("Slot") {
            if device.flag("pending") { Text("The printer record is waiting to sync.").foregroundStyle(.secondary) }
            ForEach(PhonePrinterSlot.names(for: device), id: \.self) { slot in
                let occupant = PhonePrinterSlot.occupant(on: device, in: slot)
                let row = studio.records("filaments").first { $0.recordID != nil && $0.recordID == occupant }
                let alreadyLoaded = occupant != nil && occupant == filament.recordID
                Button {
                    guard let id = filament.recordID else { return }
                    selection = StudioFilamentLoad(printer: device, slot: slot, filament: id)
                    issue = nil
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(PhonePrinterSlot.title(slot))
                            HStack(spacing: 6) {
                                if let row { PhoneMaterialDot(hex: row.text("color")) }
                                if alreadyLoaded { Text("Already loaded") }
                                else { Text(row?.title ?? (occupant == nil ? "Empty" : "Loaded filament")) }
                            }
                            .font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if alreadyLoaded || selection?.slot == slot && selection?.matches(device) == true {
                            Image(systemName: "checkmark").accessibilityHidden(true)
                        }
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(alreadyLoaded || device.flag("pending") || !canEdit || busy)
                .accessibilityAddTraits(selection?.slot == slot && selection?.matches(device) == true ? .isSelected : [])
            }
        }
    }

    private func load() {
        guard readyToRecord, let selection, let connection else { return }
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            guard connection == studio.connectionID, let device, selection.matches(device) else {
                issue = "The printer’s loads changed. Review the slot again."
                return
            }
            do {
                try await studio.save(collection: "devices", record: selection.printer, fields: selection.fields)
                dismiss()
            } catch let error as StudioAPIError where error.status == 409 {
                if studio.usesLegacyHost { await studio.refreshAfterWrite(connectionID: connection) }
                issue = error.localizedDescription
            }
            catch { issue = error.localizedDescription }
        }
    }
}

struct PhonePhotoInput: View {
    let title: String
    @Binding var photo: String?
    var labelScan: Binding<StudioLabelScan?>? = nil
    @State private var selected: PhotosPickerItem?
    @State private var generation = UUID()
    @State private var analysis: Analysis?
    @State private var usingCamera = false
    @State private var issue: String?

    private struct Analysis {
        let generation: UUID
        let data: Data
    }

    var body: some View {
        PhotosPicker(selection: Binding(get: { selected }, set: select), matching: .images) {
            Label(title, systemImage: "photo")
        }
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            Button("Use camera", systemImage: "camera") { usingCamera = true }
        }
        if photo != nil || selected != nil {
            Button("Remove photo", systemImage: "trash", role: .destructive) {
                selected = nil
                beginPhotoChange()
                photo = nil
            }
        }
        if analysis != nil { ProgressView("Reading label on this iPhone") }
        if let issue { PhoneProblem(message: issue) }
        // Both photo sources use the same normalized upload representation.
        Color.clear.frame(height: 0)
            .accessibilityHidden(true)
            .task(id: generation) { [selected, generation] in
                guard let selected else { return }
                do {
                    let bytes = try await selected.loadTransferable(type: Data.self)
                    guard !Task.isCancelled, generation == self.generation else { return }
                    guard let bytes, let image = UIImage(data: bytes) else {
                        issue = "Choose a photo that can be opened."
                        return
                    }
                    receive(image)
                } catch where !Task.isCancelled && generation == self.generation { issue = error.localizedDescription }
                catch {}
            }
            .task(id: analysis?.generation) { [analysis] in
                guard let analysis else { return }
                let reading = await StudioLabelScan.recognize(analysis.data)
                guard !Task.isCancelled, analysis.generation == generation else { return }
                labelScan?.wrappedValue = reading
                self.analysis = nil
            }
            .fullScreenCover(isPresented: $usingCamera) {
                PhoneCamera { image in
                    usingCamera = false
                    if let image {
                        selected = nil
                        beginPhotoChange()
                        receive(image)
                    }
                }.ignoresSafeArea()
            }
    }

    private func select(_ item: PhotosPickerItem?) {
        selected = item
        if item != nil { beginPhotoChange() }
    }

    private func beginPhotoChange() {
        generation = UUID()
        analysis = nil
        labelScan?.wrappedValue = nil
        issue = nil
    }

    private func receive(_ image: UIImage) {
        let largestSide = max(image.size.width, image.size.height)
        guard largestSide > 0 else { return }
        let ratio = min(1, 1200 / largestSide)
        let size = CGSize(width: image.size.width * ratio, height: image.size.height * ratio)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let thumbnail = UIGraphicsImageRenderer(size: size, format: format).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        guard let data = thumbnail.jpegData(compressionQuality: 0.68), data.count <= 750_000 else {
            issue = "This photo is too large. Choose a smaller image."
            return
        }
        issue = nil
        photo = "data:image/jpeg;base64," + data.base64EncodedString()
        if labelScan != nil { analysis = Analysis(generation: generation, data: data) }
    }
}

private struct PhoneCamera: UIViewControllerRepresentable {
    let finished: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finished) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let view = UIImagePickerController()
        view.sourceType = .camera
        view.delegate = context.coordinator
        return view
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let finished: (UIImage?) -> Void
        init(_ finished: @escaping (UIImage?) -> Void) { self.finished = finished }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finished(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            finished(info[.originalImage] as? UIImage)
        }
    }
}
