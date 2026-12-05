import SwiftUI

struct StudioPrinterControls: View {
    let studio: StudioWorkspace
    let printer: StudioRecord
    @Binding var status: StudioFields?

    @State private var showingConnection = false
    @State private var review: AMSReview?
    @State private var confirmation: PrinterCommand?
    @State private var statusEpoch = UUID()
    @State private var sending = false
    @State private var issue: String?

    private var connection: String { status?["connection"]?.string ?? "" }
    private var report: StudioFields { status?["report"]?.object ?? [:] }
    private var live: Bool { ["live", "demo"].contains(connection) }
    private var endpoint: String? { printer.recordID.map { "devices/\($0)" } }
    private var activeAPI: StudioAPI? { studio.online ? studio.api : nil }
    private var offeredCommand: PrinterCommand? {
        guard live, status?["controls"]?.bool == true, status?["pending"]?.string == nil,
              let action = status?["action"]?.string, let kind = PrinterCommand.Kind(rawValue: action),
              let token = status?["token"]?.string, !token.isEmpty else { return nil }
        return PrinterCommand(kind: kind, token: token)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Label(connectionTitle, systemImage: live ? "dot.radiowaves.left.and.right" : "antenna.radiowaves.left.and.right")
                    .font(.headline)
                Spacer()
                if connection == "demo" {
                    Text("Simulated printer").font(.caption).foregroundStyle(.secondary)
                }
            }
            if live {
                liveSummary
            } else if let timestamp = status?["seen_at"]?.string {
                let normalized = timestamp.replacingOccurrences(
                    of: #"\.\d+(?=[+-]\d\d:\d\d$|Z$)"#, with: "", options: .regularExpression
                )
                if let date = try? Date(normalized, strategy: .iso8601) {
                    HStack(spacing: 4) {
                        Text("Last report")
                        Text(date, format: .dateTime.month().day().hour().minute())
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
            }
            actions
            if let pending = status?["pending"]?.string, let kind = PrinterCommand.Kind(rawValue: pending) {
                Text("\(kind.title) requested. Waiting for the printer.").font(.caption).foregroundStyle(.secondary)
            } else if let message = status?["message"]?.string, !message.isEmpty, issue == nil {
                Text(message).font(.caption).foregroundStyle(.secondary)
            }
            if let issue {
                Label(issue, systemImage: "exclamationmark.circle")
                    .font(.caption).foregroundStyle(.orange)
            }
        }
        .padding(13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 10))
        .task(id: MonitorKey(origin: activeAPI?.origin, endpoint: endpoint)) {
            status = nil
            guard let api = activeAPI, let endpoint else { return }
            while !Task.isCancelled {
                if !sending && !showingConnection && review == nil && confirmation == nil {
                    await refresh(api, endpoint: endpoint, periodic: true)
                }
                do { try await Task.sleep(for: .seconds(4)) }
                catch { return }
            }
        }
        .sheet(isPresented: $showingConnection) {
            if let api = activeAPI, let endpoint {
                PrinterConnectionSheet(api: api, endpoint: endpoint, printerName: printer.title,
                                       paired: !connection.isEmpty && connection != "unpaired",
                                       allowsControl: status?["controls"]?.bool ?? false) { updated in
                    status = updated
                    issue = nil
                }
            }
        }
        .sheet(item: $review) { evidence in
            if let api = activeAPI, let endpoint {
                AMSReviewSheet(api: api, endpoint: endpoint, printerName: printer.title,
                               filaments: studio.records("filaments"), initial: evidence) { updated in
                    status = updated
                    issue = nil
                    await studio.refresh(force: true)
                }
            }
        }
        .confirmationDialog(
            confirmation?.kind.title ?? "Printer action",
            isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
            titleVisibility: .visible,
            presenting: confirmation
        ) { command in
            Button(command.kind.title) { Task { await send(command) } }
            Button("Cancel", role: .cancel) {}
        } message: { command in
            if connection == "demo" {
                Text("Update the simulated job on \(printer.title).")
            } else {
                Text("Send \(command.kind.rawValue) to \(printer.title).")
            }
        }
    }

    @ViewBuilder private var actions: some View {
        if activeAPI != nil && endpoint != nil {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { actionButtons }
                VStack(alignment: .leading, spacing: 8) { actionButtons }
            }
        }
    }

    @ViewBuilder private var actionButtons: some View {
        if !studio.demo && !connection.isEmpty {
            Button(connection == "unpaired" ? "Connect Printer…" : "Connection Settings…",
                   systemImage: connection == "unpaired" ? "link.badge.plus" : "gearshape") {
                statusEpoch = UUID()
                showingConnection = true
            }
            .disabled(sending)
        }
        if let status, let evidence = AMSReview(status), !evidence.bays.isEmpty {
            Button("Match AMS Slots…", systemImage: "checklist") {
                statusEpoch = UUID()
                review = evidence
            }
                .disabled(sending)
        }
        if let offeredCommand {
            Button(offeredCommand.kind.title + "…", systemImage: offeredCommand.kind.symbol) {
                statusEpoch = UUID()
                confirmation = offeredCommand
            }
            .disabled(sending)
        }
    }

    @ViewBuilder private var liveSummary: some View {
        if let job = report["job"]?.string, !job.isEmpty, Self.activeStates.contains(report["state"]?.string ?? "") {
            ViewThatFits(in: .horizontal) {
                HStack { jobSummary(job) }
                VStack(alignment: .leading, spacing: 5) { jobSummary(job) }
            }
            .font(.callout)
            if let progress = report["progress"]?.number {
                ProgressView(value: min(100, max(0, progress)), total: 100)
                    .accessibilityLabel("Print progress")
                    .accessibilityValue(progress.formatted() + "%")
            }
        }
        let temperatures = [
            report["nozzle_c"]?.number.map { "Nozzle \($0.formatted()) °C" },
            report["bed_c"]?.number.map { "Bed \($0.formatted()) °C" }
        ].compactMap { $0 }
        if !temperatures.isEmpty {
            Text(temperatures.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private func jobSummary(_ job: String) -> some View {
        Text(job).fontWeight(.medium).lineLimit(2)
        if let minutes = report["remaining_minutes"]?.int {
            Text("\(minutes) min remaining").font(.caption).foregroundStyle(.secondary)
        }
        if let progress = report["progress"]?.number {
            Text(progress.formatted() + "%").font(.caption).monospacedDigit().foregroundStyle(.secondary)
        }
    }

    private var connectionTitle: String {
        switch connection {
        case "unpaired": "Printer not connected"
        case "stale": "Printer status is stale"
        case "offline": "Printer offline"
        case "connecting": "Connecting to printer"
        case "live", "demo": Self.stateNames[report["state"]?.string ?? ""] ?? "Receiving reports"
        default: activeAPI == nil ? "Studio offline" : "Printer status"
        }
    }

    private func refresh(_ api: StudioAPI, endpoint: String, periodic: Bool = false) async {
        let epoch = statusEpoch
        do {
            let response: StudioFields = try await api.read(endpoint + "/connection")
            try Task.checkCancellation()
            if periodic && epoch != statusEpoch { return }
            status = response
            if periodic && issue == "Couldn’t read printer status." { issue = nil }
        } catch where !Task.isCancelled {
            if periodic && epoch != statusEpoch { return }
            status = nil
            if issue == nil { issue = "Couldn’t read printer status." }
        } catch {}
    }

    private func send(_ command: PrinterCommand) async {
        guard !sending, let api = activeAPI, let endpoint else { return }
        sending = true
        issue = nil
        defer { sending = false }
        do {
            let current: StudioFields = try await api.read(endpoint + "/connection")
            status = current
            guard offeredCommand == command else {
                throw StudioAPIError.http(409, "The printer state changed. Review its current status before requesting this action.")
            }
            let body = ["action": command.kind.rawValue, "token": command.token]
            status = try await api.write(endpoint + "/job-control", method: "POST", body: body)
        } catch {
            issue = error.localizedDescription
            await refresh(api, endpoint: endpoint)
        }
    }

    private static let stateNames = [
        "RUNNING": "Printing", "PAUSE": "Paused", "PAUSED": "Paused", "IDLE": "Idle",
        "FINISH": "Finished", "FAILED": "Failed", "PREPARE": "Preparing",
        "SLICING": "Slicing", "INIT": "Initializing"
    ]
    private static let activeStates = ["RUNNING", "PAUSE", "PAUSED", "PREPARE", "SLICING"]
}

private struct MonitorKey: Equatable {
    let origin: URL?
    let endpoint: String?
}

private struct PrinterCommand: Equatable {
    enum Kind: String {
        case pause, resume
        var title: String { self == .pause ? "Pause Print" : "Resume Print" }
        var symbol: String { self == .pause ? "pause" : "play" }
    }

    let kind: Kind
    let token: String
}

private struct PrinterConnectionSheet: View {
    let api: StudioAPI
    let endpoint: String
    let printerName: String
    let paired: Bool
    let allowsControl: Bool
    let updated: (StudioFields) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var serial = ""
    @State private var accessCode = ""
    @State private var controls = false
    @State private var working = false
    @State private var disconnecting = false
    @State private var issue: String?

    private var valid: Bool {
        let parts = address.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 4 && parts.allSatisfy { UInt8($0) != nil }
            && serial.trimmingCharacters(in: .whitespacesAndNewlines).range(of: #"^[A-Za-z0-9]{8,32}$"#, options: .regularExpression) != nil
            && accessCode.range(of: #"^[A-Za-z0-9]{8}$"#, options: .regularExpression) != nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text(paired ? "Connection Settings" : "Connect \(printerName)").font(.title2.weight(.semibold))
            Text("Use the IP address and LAN access code from the printer’s network settings, and the serial number from Device Info.")
                .foregroundStyle(.secondary)
            Grid(alignment: .leading, horizontalSpacing: 13, verticalSpacing: 11) {
                GridRow {
                    Text("Printer IPv4 address")
                    TextField("192.168.1.50", text: $address).accessibilityLabel("Printer IPv4 address")
                }
                GridRow {
                    Text("Serial number")
                    TextField("Printer serial number", text: $serial).accessibilityLabel("Serial number")
                }
                GridRow {
                    Text("LAN access code")
                    SecureField("Eight-character code", text: $accessCode).accessibilityLabel("LAN access code")
                }
            }
            .disabled(working)
            Toggle("Allow pause and resume", isOn: $controls).disabled(working)
            if working {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("Waiting for the studio host…").foregroundStyle(.secondary)
                }
            }
            if let issue { Text(issue).foregroundStyle(.orange) }
            HStack {
                if paired {
                    Button("Disconnect…", role: .destructive) { disconnecting = true }.disabled(working)
                }
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction).disabled(working)
                Button("Connect") { Task { await apply(disconnect: false) } }
                    .keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .disabled(!valid || working)
            }
        }
        .padding(20)
        .frame(width: 460)
        .interactiveDismissDisabled(working)
        .onAppear { controls = allowsControl }
        .confirmationDialog("Disconnect \(printerName)?", isPresented: $disconnecting, titleVisibility: .visible) {
            Button("Disconnect", role: .destructive) { Task { await apply(disconnect: true) } }
        } message: {
            Text("The studio host will forget this printer’s LAN credentials.")
        }
    }

    private func apply(disconnect: Bool) async {
        guard !working else { return }
        working = true
        issue = nil
        defer { working = false }
        do {
            if disconnect {
                let empty = StudioFields()
                _ = try await api.transfer(endpoint + "/connection", method: "DELETE", body: JSONEncoder().encode(empty))
                updated(["connection": .string("unpaired")])
            } else {
                let body: StudioFields = [
                    "address": .string(address.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "serial": .string(serial.trimmingCharacters(in: .whitespacesAndNewlines)),
                    "access_code": .string(accessCode),
                    "controls": .bool(controls)
                ]
                let response: StudioFields = try await api.write(endpoint + "/connection", method: "POST", body: body)
                updated(response)
            }
            accessCode = ""
            dismiss()
        } catch {
            issue = error.localizedDescription
        }
    }
}

private struct AMSReview: Identifiable {
    let id = UUID()
    let deviceVersion: Int
    let bays: [AMSBay]

    init?(_ status: StudioFields) {
        guard let connection = status["connection"]?.string, ["live", "demo"].contains(connection),
              let version = status["device_version"]?.int,
              let matches = status["ams_matches"]?.object else { return nil }
        deviceVersion = version
        let reported = status["report"]?.object?["ams_slots"]?.object ?? [:]
        bays = (1...4).compactMap { number in
            let slot = "ams\(number)"
            guard let fields = matches[slot]?.object, let token = fields["observation"]?.string,
                  !token.isEmpty else { return nil }
            let tray = reported["0:\(number - 1)"]?.object ?? [:]
            return AMSBay(id: slot, number: number, token: token, state: fields["state"]?.string ?? "",
                          recordedID: fields["recorded_id"]?.int,
                          candidates: fields["candidates"]?.array?.compactMap(\.int) ?? [],
                          material: tray["material"]?.string, color: tray["color"]?.string)
        }
    }
}

private struct AMSBay: Identifiable {
    let id: String
    let number: Int
    let token: String
    let state: String
    let recordedID: Int?
    let candidates: [Int]
    let material: String?
    let color: String?
    var empty: Bool { state == "empty" }
}

private struct AMSReviewSheet: View {
    let api: StudioAPI
    let endpoint: String
    let printerName: String
    let filaments: [StudioRecord]
    let updated: (StudioFields) async -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var evidence: AMSReview?
    @State private var selected: [String: Int] = [:]
    @State private var working = false
    @State private var issue: String?
    @State private var message: String?

    init(api: StudioAPI, endpoint: String, printerName: String, filaments: [StudioRecord],
         initial: AMSReview, updated: @escaping (StudioFields) async -> Void) {
        self.api = api
        self.endpoint = endpoint
        self.printerName = printerName
        self.filaments = filaments
        self.updated = updated
        _evidence = State(initialValue: initial)
        _selected = State(initialValue: Self.suggestions(initial))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Match AMS Slots").font(.title2.weight(.semibold))
            Text(printerName).foregroundStyle(.secondary)
            if let evidence, !evidence.bays.isEmpty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 9) {
                        ForEach(evidence.bays) { bay in
                            slotView(bay, evidence: evidence)
                        }
                    }
                }
                .frame(maxHeight: 430)
            } else {
                ContentUnavailableView("No current slot reports", systemImage: "checklist",
                                       description: Text("Refresh when the printer is connected."))
            }
            if let issue { Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(.orange) }
            else if let message { Text(message).foregroundStyle(.secondary) }
            HStack {
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await reload() } }.disabled(working)
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction).disabled(working)
            }
        }
        .padding(18)
        .frame(width: 515)
        .interactiveDismissDisabled(working)
    }

    private func slotView(_ bay: AMSBay, evidence: AMSReview) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("AMS bay \(bay.number)").font(.headline)
                Spacer()
                if let hex = bay.color, let color = trayColor(hex) {
                    Circle().fill(color).frame(width: 10, height: 10).accessibilityHidden(true)
                }
                Text(bay.empty ? "Reports empty" : (bay.material ?? "Unidentified filament"))
                    .foregroundStyle(.secondary)
            }
            if let recorded = filaments.first(where: { $0.recordID != nil && $0.recordID == bay.recordedID }) {
                Text((bay.state == "confirmed" ? "Matched" : "Recorded") + " · " + recorded.title)
                    .font(.caption).foregroundStyle(.secondary)
            }
            if bay.empty {
                if bay.recordedID != nil {
                    Button("Clear Assignment") { Task { await save(bay, spoolID: nil, version: evidence.deviceVersion) } }
                        .disabled(working)
                }
            } else {
                let spoolID = selected[bay.id] ?? 0
                HStack {
                    Picker("Filament for bay \(bay.number)", selection: Binding(get: { selected[bay.id] ?? 0 },
                                                                                 set: { selected[bay.id] = $0 })) {
                        Text("Choose library filament").tag(0)
                        let preferred = filaments.filter { bay.candidates.contains($0.recordID ?? 0) }
                        if !preferred.isEmpty {
                            Section("Closest matches") { filamentOptions(preferred) }
                        }
                        Section("Other filaments") { filamentOptions(filaments.filter { !bay.candidates.contains($0.recordID ?? 0) }) }
                    }
                    .labelsHidden()
                    .disabled(working)
                    Button("Confirm Match") { Task { await save(bay, spoolID: spoolID, version: evidence.deviceVersion) } }
                        .disabled(working || spoolID == 0 || bay.state == "confirmed" && spoolID == bay.recordedID)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
    }

    @ViewBuilder private func filamentOptions(_ options: [StudioRecord]) -> some View {
        ForEach(options) { filament in
            if let id = filament.recordID {
                let info = [filament.title, filament.text("brand"), filament.text("material"),
                            String(format: "F-%04lld", Int64(id))].filter { !$0.isEmpty }
                Text(info.joined(separator: " · ")).tag(id)
            }
        }
    }

    private func save(_ bay: AMSBay, spoolID: Int?, version: Int) async {
        guard !working else { return }
        working = true
        issue = nil
        message = nil
        defer { working = false }
        do {
            let latest: StudioFields = try await api.read(endpoint + "/connection")
            let current = AMSReview(latest)
            guard current?.deviceVersion == version,
                  let confirmed = current?.bays.first(where: { $0.id == bay.id }), confirmed.token == bay.token,
                  confirmed.empty == (spoolID == nil) else {
                await install(latest)
                issue = "The printer reported a change. Review the refreshed bay before confirming."
                return
            }
            let body: StudioFields = ["version": .int(version), "slot": .string(bay.id),
                                      "observation": .string(bay.token), "filament_id": spoolID.map(StudioValue.int) ?? .null]
            let _: StudioRecord = try await api.write(endpoint + "/ams-match", method: "POST", body: body)
            let response: StudioFields = try await api.read(endpoint + "/connection")
            await install(response)
            message = spoolID == nil ? "Cleared AMS bay \(bay.number)." : "Matched AMS bay \(bay.number)."
        } catch {
            issue = error.localizedDescription
            if case StudioAPIError.http(409, _) = error,
               let latest: StudioFields = try? await api.read(endpoint + "/connection") {
                await install(latest)
            }
        }
    }

    private func reload() async {
        guard !working else { return }
        working = true
        defer { working = false }
        issue = nil
        message = nil
        do {
            let status: StudioFields = try await api.read(endpoint + "/connection")
            await install(status)
        } catch { issue = error.localizedDescription }
    }

    private func install(_ status: StudioFields) async {
        evidence = AMSReview(status)
        selected = evidence.map(Self.suggestions) ?? [:]
        await updated(status)
    }

    private static func suggestions(_ evidence: AMSReview) -> [String: Int] {
        Dictionary(uniqueKeysWithValues: evidence.bays.compactMap { bay in
            let spoolID = ["consistent", "confirmed"].contains(bay.state)
                ? bay.recordedID
                : (bay.candidates.count == 1 ? bay.candidates.first : nil)
            return spoolID.map { (bay.id, $0) }
        })
    }

    private func trayColor(_ hex: String) -> Color? {
        guard hex.count == 7, hex.first == "#", let rgb = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        return Color(red: Double((rgb >> 16) & 255) / 255,
                     green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }
}
