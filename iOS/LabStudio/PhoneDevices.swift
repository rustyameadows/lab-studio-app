import SwiftUI

struct PhoneDevices: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var adding = false

    private var printers: [StudioRecord] { studio.records("devices") }

    var body: some View {
        List {
            if printers.isEmpty {
                ContentUnavailableView("No devices", systemImage: "printer",
                                       description: Text("Add a printer to track its jobs and loaded filament."))
            }
            ForEach(printers) { printer in
                NavigationLink {
                    PhonePrinterDetail(original: printer)
                } label: {
                    let status = PhonePrinterReport(studio.online ? studio.printerStatus[printer.id] : nil)
                    HStack(spacing: 14) {
                        Image(systemName: "printer")
                            .font(.title2).frame(width: 44, height: 44)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 11))
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(printer.title).font(.headline)
                            Text([printer.text("model"), printer.text("location")].filter { !$0.isEmpty }.joined(separator: " · "))
                                .foregroundStyle(.secondary)
                            if studio.online {
                                Text(status.title).font(.subheadline).foregroundStyle(.secondary)
                            }
                            if let percent = status.progress, status.hasJob {
                                ProgressView(value: percent, total: 100)
                                    .accessibilityLabel("Print progress")
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
        }
        .navigationTitle("Devices")
        .refreshable { await studio.refresh(force: true) }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Add printer", systemImage: "plus") { adding = true }
                    .disabled(!studio.hasStudio)
            }
        }
        .sheet(isPresented: $adding) { PhonePrinterEditor(original: nil) }
    }
}

private struct PhonePrinterReport {
    let fields: StudioFields

    init(_ fields: StudioFields?) { self.fields = fields ?? [:] }

    var connection: String { fields["connection"]?.string ?? "" }
    var isLive: Bool { connection == "live" || connection == "demo" }
    var report: StudioFields { isLive ? fields["report"]?.object ?? [:] : [:] }
    var state: String { report["state"]?.string ?? "" }
    var progress: Double? { report["progress"]?.number.map { min(100, max(0, $0)) } }
    var hasJob: Bool { ["RUNNING", "PAUSED", "PAUSE", "SLICING", "PREPARE"].contains(state) }
    var seenAt: String? { fields["seen_at"]?.string }
    var reportedAt: Date? {
        guard let seenAt else { return nil }
        return (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(seenAt))
            ?? (try? Date.ISO8601FormatStyle().parse(seenAt))
    }
    var hasPendingCommand: Bool { fields["pending"].map { $0 != .null } ?? false }
    var commandFeedback: String? {
        if hasPendingCommand {
            if let raw = fields["pending"]?.string, let action = PhonePrinterCommand.Kind(rawValue: raw) {
                return action.title + " requested. Waiting for the printer."
            }
            return "Waiting for the printer."
        }
        guard let message = fields["message"]?.string, !message.isEmpty else { return nil }
        return message
    }
    var trays: [PhonePrinterTray] {
        (report["ams_slots"]?.object ?? [:]).compactMap { key, value in
            guard let tray = PhonePrinterTray(key: key, value: value),
                  tray.unit != 0 || report["first_ams_present"]?.bool != false else { return nil }
            return tray
        }.sorted { ($0.unit, $0.bay, $0.id) < ($1.unit, $1.bay, $1.id) }
    }

    var title: String {
        switch connection {
        case "live", "demo":
            switch state {
            case "RUNNING": "Printing"
            case "PAUSED", "PAUSE": "Paused"
            case "IDLE": "Idle"
            case "FINISH": "Finished"
            case "FAILED": "Failed"
            case "SLICING": "Slicing"
            case "PREPARE": "Preparing"
            case "INIT": "Initializing"
            default: "Receiving reports"
            }
        case "unpaired": "Not paired"
        case "offline": "Printer offline"
        case "stale": "Status is stale"
        case "connecting": "Connecting"
        default: "Status unavailable"
        }
    }

    var command: PhonePrinterCommand? {
        guard isLive, fields["controls"]?.bool == true, !hasPendingCommand,
              let raw = fields["action"]?.string, let action = PhonePrinterCommand.Kind(rawValue: raw),
              action.matches(state),
              let token = fields["token"]?.string, !token.isEmpty else { return nil }
        return PhonePrinterCommand(kind: action, token: token)
    }
}

private struct PhonePrinterTray: Identifiable {
    let id: String
    let unit: Int
    let bay: Int
    let material: String
    let color: String?

    var title: String { "AMS \(unit + 1) · Bay \(bay + 1)" }

    init?(key: String, value: StudioValue) {
        let parts = key.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, let unit = Int(parts[0]), (0...999).contains(unit),
              let bay = Int(parts[1]), (0...3).contains(bay) else { return nil }
        id = key
        self.unit = unit
        self.bay = bay
        if value == .null {
            material = "Empty"
            color = nil
        } else if let tray = value.object {
            let name = tray["material"]?.string ?? ""
            material = name.isEmpty ? "Unidentified" : name
            color = tray["color"]?.string.flatMap { $0.range(of: #"^#[a-fA-F0-9]{6}$"#, options: .regularExpression) == nil ? nil : $0 }
        } else {
            return nil
        }
    }
}

private struct PhonePrinterCommand: Equatable {
    enum Kind: String {
        case pause, resume
        var title: String { self == .pause ? "Pause print" : "Resume print" }
        var icon: String { self == .pause ? "pause.fill" : "play.fill" }

        func matches(_ state: String) -> Bool {
            switch self {
            case .pause: state == "RUNNING"
            case .resume: state == "PAUSE" || state == "PAUSED"
            }
        }
    }
    let kind: Kind
    let token: String
}

private struct PhonePrinterStatus {
    private(set) var report: PhonePrinterReport?
    private(set) var lastReportedAt: Date?
    private(set) var receivedAt: Date?

    mutating func update(_ fields: StudioFields, receivedAt: Date? = nil) {
        let report = PhonePrinterReport(fields)
        self.report = report
        self.receivedAt = receivedAt
        if report.connection == "unpaired" {
            lastReportedAt = nil
        } else if let date = report.reportedAt {
            lastReportedAt = date
        }
    }

    mutating func markStale() {
        update(["connection": .string("stale")])
    }
}

private struct PhonePrinterDetail: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let original: StudioRecord
    @State private var printerStatus = PhonePrinterStatus()
    @State private var monitorScope: MonitorScope?
    @State private var statusRequest = 0
    @State private var sheet: Editor?
    @State private var requested: PhonePrinterCommand?
    @State private var removing = false
    @State private var busy = false
    @State private var issue: String?
    @State private var following = false
    @State private var exportingModel = false
    @State private var modelFile: URL?

    private enum Editor: String, Identifiable {
        case device, loads, connection, match
        var id: String { rawValue }
    }

    private var printer: StudioRecord { studio.records("devices").first(where: { $0.id == original.id }) ?? original }
    private var status: PhonePrinterReport {
        guard studio.online, !studio.opening else { return PhonePrinterReport(nil) }
        if monitorScope == monitorKey.scope, let report = printerStatus.report { return report }
        return PhonePrinterReport(studio.printerStatus[printer.id])
    }
    private var slotNames: [String] { PhonePrinterSlot.names(for: printer) }
    private var endpoint: String? { printer.recordID.map { "devices/" + String($0) } }
    private var filaments: [StudioRecord] { studio.records("filaments") }
    private var hasModel: Bool {
        let model = printer.text("model").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return ["p1s", "p2s", "bambu lab p1s", "bambu lab p2s"].contains(model)
    }

    private var sceneLoads: [String: StudioPrinterReel] {
        PhonePrinterSceneLoads.resolve(recorded: printer.fields["loads"]?.object ?? [:],
                                       status: status.fields, filaments: filaments, profile: { studio.profile($0) })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                stage
                if hasModel {
                    Button("Share 3D Model", systemImage: "square.and.arrow.up") { Task { await shareModel() } }
                        .buttonStyle(.bordered)
                        .disabled(exportingModel || !studio.online || endpoint == nil)
                }
                jobCard
                recordedSlots
                if !printer.text("notes").isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Notes").font(.headline)
                        Text(printer.text("notes")).foregroundStyle(.secondary)
                    }
                }
            }
            .padding(20)
        }
        .modifier(PhoneShare(url: $modelFile))
        .navigationTitle(printer.title)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button("Edit printer", systemImage: "square.and.pencil") { sheet = .device }
                        .disabled(printer.flag("pending"))
                    if !studio.demo, endpoint != nil, studio.online {
                        Button(status.connection == "unpaired" ? "Pair printer" : "Connection settings",
                               systemImage: "link") { sheet = .connection }
                    }
                    Button("Delete printer", systemImage: "trash", role: .destructive) { removing = true }
                        .disabled(printer.flag("pending"))
                } label: {
                    Label("Printer actions", systemImage: "ellipsis.circle")
                }
            }
        }
        .sheet(item: $sheet, onDismiss: { Task { await refresh() } }) { next in
            switch next {
            case .device: PhonePrinterEditor(original: printer)
            case .loads: PhonePrinterLoads(printer: printer)
            case .connection:
                if let endpoint { PhonePrinterConnection(printer: printer, endpoint: endpoint, status: status) }
            case .match:
                if let endpoint, let evidence = PhoneAMSReport(status.fields) {
                    PhonePrinterMatch(endpoint: endpoint, initial: evidence)
                }
            }
        }
        .confirmationDialog(requested?.kind.title ?? "Printer action", isPresented: Binding(
            get: { requested != nil }, set: { if !$0 { requested = nil } }
        ), titleVisibility: .visible, presenting: requested) { action in
            Button(action.kind.title) { Task { await send(action) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(studio.demo ? "Update the simulated job." : "Send this request to " + printer.title + ".")
        }
        .confirmationDialog("Delete " + printer.title + "?", isPresented: $removing, titleVisibility: .visible) {
            Button("Delete printer", role: .destructive) { Task { await remove() } }
            Button("Cancel", role: .cancel) {}
        }
        .alert("Printer", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("OK", role: .cancel) { issue = nil }
        } message: { Text(issue ?? "") }
        .task(id: monitorKey) { [monitorKey] in await monitor(monitorKey) }
        .refreshable {
            await studio.refresh(force: true)
            await refresh()
        }
    }

    private struct MonitorKey: Equatable {
        let scope: MonitorScope
        let reachable: Bool
    }

    private struct MonitorScope: Equatable {
        let connectionID: UUID
        let endpoint: String?
        let studioKey: String?
    }

    private var monitorKey: MonitorKey {
        MonitorKey(scope: MonitorScope(connectionID: studio.connectionID, endpoint: endpoint, studioKey: activityStudioKey),
                   reachable: studio.online && !studio.opening)
    }
    private var canReadReport: Bool { sheet == nil && requested == nil && !busy }

    private func monitor(_ key: MonitorKey) async {
        guard !Task.isCancelled, key == monitorKey else { return }
        if monitorScope != key.scope {
            monitorScope = key.scope
            printerStatus = PhonePrinterStatus()
            if let cached = studio.printerStatus[printer.id] { printerStatus.update(cached) }
            requested = nil
        }
        following = StudioSystemIntegration.isFollowing(printerID: printer.id, studioKey: activityStudioKey)
        guard key.reachable, key.scope.endpoint != nil else {
            requested = nil
            printerStatus.markStale()
            return
        }
        while !Task.isCancelled {
            if canReadReport { await refresh() }
            do { try await Task.sleep(for: .seconds(5)) }
            catch { return }
        }
    }

    private var stage: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 22).fill(PhoneColor.panel)
            if hasModel {
                StudioPrinterPreview(origin: studio.api?.origin ?? Bundle.main.bundleURL, model: printer.text("model"),
                                     accessory: printer.text("accessory"), loads: sceneLoads, interactive: true)
                    .clipShape(RoundedRectangle(cornerRadius: 22))
            } else {
                VStack(spacing: 10) {
                    Image(systemName: "printer").font(.system(size: 54, weight: .light))
                    Text(printer.text("model")).font(.headline)
                }
                .foregroundStyle(.secondary)
            }
        }
        .frame(height: 264)
    }

    private var jobCard: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(alignment: .firstTextBaseline) {
                Label(studio.online ? status.title : "Studio offline",
                      systemImage: status.isLive ? "antenna.radiowaves.left.and.right" : "printer")
                    .font(.headline)
                Spacer()
                if status.connection == "demo" { Text("Simulated").font(.caption).foregroundStyle(.secondary) }
            }
            if !printer.text("location").isEmpty {
                Text(printer.text("location")).font(.subheadline).foregroundStyle(.secondary)
            }
            if status.hasJob {
                if let job = status.report["job"]?.string, !job.isEmpty { Text(job).font(.body.weight(.medium)) }
                if let percent = status.progress {
                    ProgressView(value: percent, total: 100)
                        .accessibilityLabel("Print progress")
                        .accessibilityValue(percent.formatted() + "%")
                }
                if let minutes = status.report["remaining_minutes"]?.int {
                    Text("\(minutes) min remaining").font(.caption).foregroundStyle(.secondary)
                }
            }
            let temperatures = [
                status.report["nozzle_c"]?.number.map { "Nozzle \($0.formatted()) °C" },
                status.report["bed_c"]?.number.map { "Bed \($0.formatted()) °C" },
            ].compactMap { $0 }
            if !temperatures.isEmpty { Text(temperatures.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
            if !status.isLive, monitorScope == monitorKey.scope, let lastReportedAt = printerStatus.lastReportedAt {
                LabeledContent("Last report", value: lastReportedAt.formatted(date: .abbreviated, time: .standard))
                    .font(.footnote).foregroundStyle(.secondary)
            }
            let trays = status.trays
            if !trays.isEmpty {
                DisclosureGroup("AMS report") {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(trays) { tray in
                            LabeledContent(tray.title) {
                                HStack(spacing: 6) {
                                    if let color = tray.color { PhoneMaterialDot(hex: color) }
                                    Text(tray.material)
                                }
                            }
                        }
                    }
                    .font(.footnote).padding(.top, 6)
                }
                .font(.subheadline)
            }
            if let command = status.command {
                Button(command.kind.title, systemImage: command.kind.icon) { requested = command }
                    .buttonStyle(.borderedProminent).disabled(busy || !monitorKey.reachable)
            }
            if following {
                Button("Stop Live Activity", systemImage: "livephoto.slash") {
                    Task {
                        await StudioSystemIntegration.stopFollowing(printerID: printer.id, studioKey: activityStudioKey)
                        following = false
                    }
                }
            } else if StudioSystemIntegration.canFollow, let activityPrinter, activityPrinter.phase.hasActiveJob,
                      activityPrinter.freshReportDate(at: .now) != nil {
                Button("Follow on Lock Screen", systemImage: "livephoto") { follow() }
            }
            if busy && !status.hasPendingCommand {
                ProgressView("Sending request").font(.footnote)
            } else if let message = status.commandFeedback {
                Text(message).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.42), in: RoundedRectangle(cornerRadius: 18))
    }

    private var recordedSlots: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Filament loads").font(.headline)
                Spacer()
                Button("Edit", systemImage: "square.and.pencil") { sheet = .loads }
                    .disabled(printer.flag("pending") || endpoint == nil)
            }
            ForEach(slotNames, id: \.self) { slot in
                let id = printer.fields["loads"]?.object?[slot]?.int
                let spool = filaments.first { $0.recordID != nil && $0.recordID == id }
                HStack(spacing: 8) {
                    Text(PhonePrinterSlot.title(slot)).foregroundStyle(.secondary)
                    Spacer()
                    if let spool {
                        PhoneMaterialDot(hex: spool.text("color"))
                        Text(spool.title).lineLimit(2)
                    } else {
                        Text("Empty").foregroundStyle(.secondary)
                    }
                }
            }
            if let evidence = PhoneAMSReport(status.fields), !evidence.bays.isEmpty {
                Button("Match AMS reports", systemImage: "checklist") { sheet = .match }
                    .buttonStyle(.bordered)
                    .disabled(!studio.online || endpoint == nil)
            }
        }
    }

    private func refresh() async {
        let key = monitorKey
        guard key.reachable, monitorScope == key.scope, !busy, let api = studio.api, let endpoint = key.scope.endpoint else { return }
        statusRequest &+= 1
        let request = statusRequest
        do {
            let fresh: StudioFields = try await api.read(endpoint + "/connection")
            guard !Task.isCancelled, key == monitorKey, request == statusRequest else { return }
            printerStatus.update(fresh, receivedAt: .now)
        } catch where !Task.isCancelled && key == monitorKey && request == statusRequest {
            printerStatus.markStale()
        } catch {}
    }

    private func send(_ action: PhonePrinterCommand) async {
        let key = monitorKey
        guard !busy, key.reachable, monitorScope == key.scope, let api = studio.api,
              let endpoint = key.scope.endpoint, status.command == action else { return }
        busy = true
        statusRequest &+= 1
        defer { busy = false }
        do {
            let latest: StudioFields = try await api.read(endpoint + "/connection")
            guard !Task.isCancelled, key == monitorKey else { return }
            printerStatus.update(latest, receivedAt: .now)
            guard PhonePrinterReport(latest).command == action else {
                issue = "The printer changed state. Review the current job."
                return
            }
            let request: StudioFields = ["action": .string(action.kind.rawValue), "token": .string(action.token)]
            let result: StudioFields = try await api.write(endpoint + "/job-control", method: "POST", body: request)
            guard !Task.isCancelled, key == monitorKey else { return }
            printerStatus.update(result, receivedAt: .now)
            await studio.refresh(force: true)
        } catch where !Task.isCancelled && key == monitorKey {
            printerStatus.markStale()
            issue = error.localizedDescription
        } catch {}
    }

    private var activityStudioKey: String? {
        StudioWidgetSnapshot.scope(studioID: studio.studioID, origin: studio.api?.origin)
    }

    private var activityPrinter: StudioWidgetSnapshot.Printer? {
        guard monitorScope == monitorKey.scope, let receivedAt = printerStatus.receivedAt else { return nil }
        return StudioWidgetSnapshot.Printer(id: printer.id, name: printer.title,
                                            connection: status.fields["connection"]?.string, state: status.state,
                                            progress: status.report["progress"]?.int, seenAt: status.seenAt,
                                            observedAt: receivedAt)
    }

    private func follow() {
        guard let observedAt = printerStatus.receivedAt, let tracked = activityPrinter else { return }
        let data = StudioWidgetSnapshot(observedAt: observedAt, filamentCount: filaments.count,
                                        swatchedCount: filaments.filter { $0.flag("swatched") }.count,
                                        deviceCount: studio.records("devices").count,
                                        featuredFilament: nil, printers: [tracked], isDemo: studio.demo,
                                        studioKey: activityStudioKey)
        do {
            try StudioSystemIntegration.follow(tracked, in: data)
            following = true
        } catch { issue = error.localizedDescription }
    }

    private func remove() async {
        do {
            try await studio.save(collection: "devices", record: printer, fields: nil, deleting: true)
            dismiss()
        } catch { issue = error.localizedDescription }
    }

    private func shareModel() async {
        guard let endpoint, studio.online, !exportingModel else { return }
        exportingModel = true
        defer { exportingModel = false }
        do {
            modelFile = try await studio.download(endpoint + "/model", fallback: "printer.glb")
        } catch {
            issue = error.localizedDescription
        }
    }
}

private enum PhonePrinterSlot {
    static func names(for printer: StudioRecord) -> [String] {
        printer.text("accessory") == "ams-2-pro" ? ["ams1", "ams2", "ams3", "ams4", "rear"] : ["rear"]
    }

    static func title(_ key: String) -> String {
        key == "rear" ? "Rear spool" : "AMS bay " + String(key.dropFirst(3))
    }
}

private struct PhonePrinterEditor: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let original: StudioRecord?
    @State private var fields: StudioFields
    @State private var saving = false
    @State private var issue: String?

    init(original: StudioRecord?) {
        self.original = original
        _fields = State(initialValue: original?.fields ?? [:])
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Printer") {
                    TextField("Name", text: field("name"))
                    TextField("Model", text: field("model"))
                    TextField("Location", text: field("location"))
                    Picker("Accessory", selection: field("accessory")) {
                        Text("None").tag("")
                        Text("AMS 2 Pro").tag("ams-2-pro")
                    }
                    TextField("Notes", text: field("notes"), axis: .vertical)
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle(original == nil ? "Add Printer" : "Edit Printer")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(saving || !ready)
                }
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private var ready: Bool {
        ["name", "model"].allSatisfy { !(fields[$0]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private func field(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.string ?? "" }, set: { fields[key] = .string($0) })
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            try await studio.save(collection: "devices", record: original, fields: fields)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private struct PhonePrinterLoads: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let printer: StudioRecord
    @State private var loads: StudioFields
    @State private var saving = false
    @State private var issue: String?

    init(printer: StudioRecord) {
        self.printer = printer
        _loads = State(initialValue: printer.fields["loads"]?.object ?? [:])
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Recorded slots") {
                    ForEach(PhonePrinterSlot.names(for: printer), id: \.self) { slot in
                        Picker(PhonePrinterSlot.title(slot), selection: assignment(slot)) {
                            Text("Empty").tag(0)
                            ForEach(studio.records("filaments").filter { $0.recordID != nil }) { spool in
                                Text(spool.title).tag(spool.recordID ?? 0)
                            }
                        }
                    }
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle("Filament Loads")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { await save() } }.disabled(saving)
                }
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private func assignment(_ slot: String) -> Binding<Int> {
        Binding(get: { loads[slot]?.int ?? 0 }, set: { loads[slot] = $0 == 0 ? nil : .int($0) })
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            var values = printer.fields
            values["loads"] = .object(loads)
            try await studio.save(collection: "devices", record: printer, fields: values)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private struct PhonePrinterConnection: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let printer: StudioRecord
    let endpoint: String
    let status: PhonePrinterReport
    @State private var address = ""
    @State private var serial = ""
    @State private var accessCode = ""
    @State private var controls = false
    @State private var removing = false
    @State private var busy = false
    @State private var issue: String?

    private var valid: Bool {
        let octets = address.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false)
        return octets.count == 4 && octets.allSatisfy { !$0.isEmpty && UInt8($0) != nil }
            && serial.trimmingCharacters(in: .whitespacesAndNewlines).range(of: #"^[a-zA-Z0-9]{8,32}$"#, options: .regularExpression) != nil
            && accessCode.range(of: #"^[a-zA-Z0-9]{8}$"#, options: .regularExpression) != nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("LAN connection") {
                    TextField("Printer IP address", text: $address)
                        #if os(iOS)
                        .keyboardType(.numbersAndPunctuation).textContentType(.URL)
                        #endif
                    TextField("Serial number", text: $serial)
                    SecureField("LAN access code", text: $accessCode)
                    Toggle("Allow pause and resume", isOn: $controls)
                }
                if status.connection != "unpaired" {
                    Section {
                        Button("Forget printer credentials", role: .destructive) { removing = true }
                    }
                }
                if busy { Section { ProgressView("Waiting for the studio host") } }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .disabled(busy)
            .navigationTitle("Connection Settings")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Pair") { Task { await update() } }.disabled(!valid || busy)
                }
            }
            .confirmationDialog("Disconnect " + printer.title + "?", isPresented: $removing, titleVisibility: .visible) {
                Button("Forget credentials", role: .destructive) { Task { await update(forget: true) } }
            }
        }
        .onAppear { controls = status.fields["controls"]?.bool ?? false }
        .interactiveDismissDisabled(busy)
    }

    private func update(forget: Bool = false) async {
        guard !studio.demo, studio.online, let api = studio.api else { return }
        busy = true
        defer { busy = false }
        do {
            if forget {
                let body = try JSONEncoder().encode(StudioFields())
                _ = try await api.transfer(endpoint + "/connection", method: "DELETE", body: body)
            } else {
                let fields: StudioFields = [
                    "address": .string(address.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "serial": .string(serial.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "access_code": .string(accessCode), "controls": .bool(controls),
                ]
                let _: StudioFields = try await api.write(endpoint + "/connection", method: "POST", body: fields)
            }
            accessCode = ""
            await studio.refresh(force: true)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

private struct PhoneAMSReport {
    struct Bay: Identifiable {
        let id: String
        let observation: String
        let material: String?
        let color: String?
        let empty: Bool
        let state: String
        let candidates: [Int]
        let recorded: Int?
    }

    let version: Int
    let bays: [Bay]

    init?(_ fields: StudioFields) {
        guard ["live", "demo"].contains(fields["connection"]?.string ?? ""),
              let revision = fields["device_version"]?.int, let matches = fields["ams_matches"]?.object else { return nil }
        version = revision
        let trays = fields["report"]?.object?["ams_slots"]?.object ?? [:]
        bays = (1...4).compactMap { number in
            let slot = "ams\(number)"
            guard let evidence = matches[slot]?.object, let key = evidence["observation"]?.string, !key.isEmpty else { return nil }
            let tray = trays["0:\(number - 1)"]?.object
            let state = evidence["state"]?.string ?? ""
            return Bay(id: slot, observation: key, material: tray?["material"]?.string,
                       color: tray?["color"]?.string, empty: state == "empty", state: state,
                       candidates: evidence["candidates"]?.array?.compactMap(\.int) ?? [],
                       recorded: evidence["recorded_id"]?.int)
        }
    }
}

private struct PhonePrinterMatch: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let endpoint: String
    @State private var evidence: PhoneAMSReport?
    @State private var matches: [String: Int] = [:]
    @State private var busy = false
    @State private var issue: String?

    init(endpoint: String, initial: PhoneAMSReport) {
        self.endpoint = endpoint
        _evidence = State(initialValue: initial)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let evidence, !evidence.bays.isEmpty {
                    ForEach(evidence.bays) { bay in
                        Section(PhonePrinterSlot.title(bay.id)) {
                            HStack {
                                if let color = bay.color { PhoneMaterialDot(hex: color) }
                                Text(bay.empty ? "Reported empty" : bay.material ?? "Unknown material")
                                    .foregroundStyle(.secondary)
                            }
                            if !bay.empty {
                                Picker("Library filament", selection: Binding(
                                    get: { matches[bay.id] ?? bay.recorded ?? 0 },
                                    set: { matches[bay.id] = $0 }
                                )) {
                                    Text("Choose filament").tag(0)
                                    let all = studio.records("filaments").filter { $0.recordID != nil }
                                    if !bay.candidates.isEmpty {
                                        Section("Closest matches") {
                                            ForEach(all.filter { bay.candidates.contains($0.recordID ?? 0) }) {
                                                Text($0.title).tag($0.recordID ?? 0)
                                            }
                                        }
                                    }
                                    ForEach(all.filter { !bay.candidates.contains($0.recordID ?? 0) }) {
                                        Text($0.title).tag($0.recordID ?? 0)
                                    }
                                }
                            }
                            let selection = matches[bay.id] ?? bay.recorded ?? 0
                            Button(bay.empty ? "Clear assignment" : "Confirm match") {
                                Task { await confirm(bay, previousVersion: evidence.version, filament: bay.empty ? nil : selection) }
                            }
                            .disabled(busy || (bay.empty ? bay.recorded == nil : selection <= 0 ||
                                              (bay.state == "confirmed" && selection == bay.recorded)))
                        }
                    }
                } else {
                    ContentUnavailableView("No current AMS report", systemImage: "tray")
                }
                if let issue { Section { Text(issue).foregroundStyle(.red) } }
            }
            .navigationTitle("Match AMS Slots")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() }.disabled(busy) } }
        }
        .interactiveDismissDisabled(busy)
    }

    private func confirm(_ bay: PhoneAMSReport.Bay, previousVersion: Int, filament: Int?) async {
        guard !busy, studio.online, let api = studio.api else { return }
        busy = true
        defer { busy = false }
        issue = nil
        do {
            let latest: StudioFields = try await api.read(endpoint + "/connection")
            let fresh = PhoneAMSReport(latest)
            guard studio.online, studio.api?.origin == api.origin, fresh?.version == previousVersion,
                  let current = fresh?.bays.first(where: { $0.id == bay.id }),
                  current.observation == bay.observation, current.empty == (filament == nil) else {
                evidence = fresh
                matches = [:]
                issue = "The AMS report changed. Review the latest slots before confirming."
                return
            }
            let fields: StudioFields = ["version": .int(previousVersion), "slot": .string(bay.id),
                                        "observation": .string(bay.observation), "filament_id": filament.map(StudioValue.int) ?? .null]
            let _: StudioRecord = try await api.write(endpoint + "/ams-match", method: "POST", body: fields)
            let refreshed: StudioFields = try await api.read(endpoint + "/connection")
            evidence = PhoneAMSReport(refreshed)
            matches = [:]
            await studio.refresh(force: true)
        } catch { issue = error.localizedDescription }
    }
}

private nonisolated enum PhonePrinterSceneLoads {
    static func resolve(recorded: StudioFields, status: StudioFields, filaments: [StudioRecord],
                        profile: (String) -> StudioFields?) -> [String: StudioPrinterReel] {
        let assignments = status["recorded_loads"]?.object ?? recorded
        var loads = assignments.compactMapValues { assignment -> StudioPrinterReel? in
            guard let id = assignment.int, let spool = filaments.first(where: { $0.recordID == id }) else { return nil }
            let package = profile(spool.text("profile_id"))
            // Refills appear mounted on the reusable carrier in a printer portrait.
            let carrier = package?["format"]?.string == "refill" ? "#d4d3cd" : package?["appearance"]?.object?["tone"]?.string
            return StudioPrinterReel(filamentHex: spool.text("color"), carrierHex: carrier)
        }
        guard let connection = status["connection"]?.string, ["demo", "live"].contains(connection),
              let report = status["report"]?.object else { return loads }

        let confirmedStates = ["confirmed", "consistent"]
        let feederPresent = report["first_ams_present"]?.bool != false
        let slots = report["ams_slots"]?.object
        let matches = status["ams_matches"]?.object
        for index in 0..<4 {
            let slot = "ams\(index + 1)"
            if !feederPresent { loads.removeValue(forKey: slot) }
            guard let tray = slots?["0:\(index)"] else { continue }
            if tray == .null {
                loads.removeValue(forKey: slot)
            } else {
                let confidence = matches?[slot]?.object?["state"]?.string ?? ""
                if !confirmedStates.contains(confidence) || loads[slot] == nil {
                    let observedColor = tray.object?["color"]?.string ?? ""
                    loads[slot] = StudioPrinterReel(filamentHex: observedColor.isEmpty ? "#888888" : observedColor,
                                                   carrierHex: nil)
                }
            }
        }
        return loads
    }
}
