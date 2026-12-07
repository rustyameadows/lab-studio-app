import SwiftUI
import UIKit

@main
struct LabStudioApp: App {
    @UIApplicationDelegateAdaptor private var appDelegate: LabStudioQuickActionAppDelegate

    var body: some Scene {
        WindowGroup {
            PhoneHome()
                .tint(PhoneColor.accent)
        }
        .backgroundTask(.appRefresh(StudioPrinterBackgroundRefresh.taskIdentifier)) {
            await StudioPrinterBackgroundRefresh.refresh()
        }
    }
}

private final class LabStudioQuickActionAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        if session.role == .windowApplication {
            configuration.delegateClass = LabStudioQuickActionSceneDelegate.self
        }
        return configuration
    }
}

private final class LabStudioQuickActionSceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        _ = request(options.shortcutItem)
    }

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem) async -> Bool {
        request(shortcutItem)
    }

    private func request(_ shortcutItem: UIApplicationShortcutItem?) -> Bool {
        guard let shortcutItem, let route = StudioShortcutRoute(quickActionType: shortcutItem.type) else { return false }
        route.request()
        return true
    }
}

private enum PhoneTab: String, CaseIterable {
    case home, design, materials, patterns
}

nonisolated enum PhoneHomeDestination: Hashable, Sendable {
    case objects, palettes, bench, devices, tools
    case printer(StudioWidgetPrinterSelection)
}

private struct PhoneHome: View {
    @Environment(\.scenePhase) private var phase
    @AppStorage("studioAddress") private var address = ""
    @State private var studio = PhoneStudio()
    @State private var tab = PhoneTab.home
    @State private var restored = false
    @State private var showConnections = false
    @State private var incomingInvite: URL?
    @State private var materialsStackRevision = 0
    @State private var homePath: [PhoneHomeDestination] = []

    var body: some View {
        let publishableSnapshot = studio.online ? widgetSnapshot : nil
        Group {
            if studio.hasStudio {
                tabs
                    .id(studio.studioID ?? studio.connectionID.uuidString)
            } else {
                PhoneConnectionView(initialAddress: address) { selected in
                    address = selected
                }
            }
        }
        .environment(studio)
        .sheet(isPresented: $showConnections, onDismiss: { incomingInvite = nil }) {
            PhoneConnectionView(initialAddress: address, isSheet: true, incomingInvite: incomingInvite) { selected in
                address = selected
                showConnections = false
            }
            .environment(studio)
        }
        .onOpenURL { url in
            if url.scheme?.lowercased() == "labstudio", url.host()?.lowercased() == "pair" {
                incomingInvite = url
                showConnections = true
            } else if let selection = StudioWidgetPrinterSelection(url: url) {
                routeTo(.devices, printer: selection)
            } else if let route = StudioShortcutRoute(url: url) {
                routeTo(route)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: StudioShortcutRoute.didRequest)) { _ in
            takeShortcut()
        }
        .onChange(of: phase) {
            if phase == .background { StudioPrinterBackgroundRefresh.schedule() }
        }
        .task(id: phase) {
            guard phase == .active else { return }
            takeShortcut()
            if !restored {
                await studio.restore(address)
                restored = !Task.isCancelled
            }
            while !Task.isCancelled {
                await studio.refresh()
                do { try await Task.sleep(for: .seconds(6)) } catch { return }
            }
        }
        .task(id: publishableSnapshot) {
            guard let publishableSnapshot, !Task.isCancelled else { return }
            StudioPrinterBackgroundRefresh.rememberStudio(publishableSnapshot, origin: studio.backgroundPrinterOrigin,
                                                          connectionID: studio.connectionID)
            await StudioSystemIntegration.publish(publishableSnapshot)
        }
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            homeStack
                .tabItem { Label("Home", systemImage: "house") }.tag(PhoneTab.home)
                .badge(studio.pending.count)
            NavigationStack { PhoneDesign() }
                .tabItem { Label("Design", systemImage: "cube.transparent") }.tag(PhoneTab.design)
            NavigationStack { PhoneLibrary() }
                .id(materialsStackRevision)
                .tabItem { Label("Materials", systemImage: "circle.hexagongrid") }.tag(PhoneTab.materials)
            NavigationStack { PhonePatterns() }
                .tabItem { Label("Patterns", systemImage: "square.grid.3x3") }.tag(PhoneTab.patterns)
        }
        .background(PhoneColor.paper)
    }

    private var homeStack: some View {
        NavigationStack(path: $homePath) {
            PhoneStart(
                openDesign: { tab = .design },
                openMaterials: { tab = .materials },
                openPatterns: { tab = .patterns },
                showConnections: { showConnections = true },
                openObjects: { homePath.append(.objects) }
            )
            .navigationDestination(for: PhoneHomeDestination.self) { destination in
                homeDestination(destination)
            }
        }
    }

    @ViewBuilder private func homeDestination(_ destination: PhoneHomeDestination) -> some View {
        switch destination {
        case .objects: PhoneDesign(objectsOnly: true)
        case .palettes: PhonePalettes()
        case .bench: PhoneBench()
        case .devices: PhoneDevices()
        case .tools: PhoneStudioHub(showConnections: { showConnections = true })
        case .printer(let selection):
            if selection.studioKey == widgetStudioKey,
               let printer = studio.records("devices").first(where: { $0.recordID == selection.recordID }) {
                PhonePrinterDetail(original: printer)
            } else {
                ContentUnavailableView("Printer unavailable", systemImage: "printer",
                                       description: Text("Open the Studio that contains this printer."))
                    .navigationTitle("Printer")
            }
        }
    }

    private var widgetStudioKey: String? {
        StudioWidgetSnapshot.scope(studioID: studio.studioID, origin: studio.api?.origin)
    }

    private var widgetSnapshot: StudioWidgetSnapshot? {
        guard let date = studio.lastUpdated else { return nil }
        let rows = studio.records("filaments")
        let featured = rows.first.map { StudioWidgetSnapshot.Filament(name: $0.title, colorHex: $0.text("color", fallback: "#777777")) }
        let devices = studio.records("devices")
        let printers = devices.compactMap { printer -> StudioWidgetSnapshot.Printer? in
            guard let recordID = printer.recordID else { return nil }
            let state = studio.printerStatus[printer.id] ?? [:]
            return StudioWidgetSnapshot.Printer(id: String(recordID), name: printer.title, status: state, observedAt: date)
        }
        return StudioWidgetSnapshot(observedAt: date, filamentCount: rows.count, swatchedCount: rows.filter { $0.flag("swatched") }.count,
                                    deviceCount: devices.count, featuredFilament: featured, printers: printers, isDemo: studio.demo,
                                    studioKey: widgetStudioKey)
    }

    private func takeShortcut() {
        if let route = StudioShortcutRoute.takePending() { routeTo(route) }
    }

    private func routeTo(_ destination: StudioShortcutRoute, printer: StudioWidgetPrinterSelection? = nil) {
        showConnections = false
        switch destination {
        case .library:
            materialsStackRevision &+= 1
            tab = .materials
        case .bench:
            homePath = [.bench]
            tab = .home
        case .devices:
            // A fresh destination also replaces any printer detail pushed above the old list.
            homePath = [.devices]
            if let printer { homePath.append(.printer(printer)) }
            tab = .home
        }
    }
}

private struct PhoneConnectionView: View {
    private enum Method: String, CaseIterable {
        case nearby = "Nearby"
        case address = "Studio address"
        case pair = "Invite"

        var instruction: String {
            switch self {
            case .nearby: "On Linux, open Share Studio and choose Pair a device."
            case .address: "Enter the address of your Lab Studio host."
            case .pair: "Scan the QR code in Camera or paste the invite from Share Studio."
            }
        }
    }

    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let initialAddress: String
    var isSheet = false
    var incomingInvite: URL?
    let didConnect: (String) -> Void
    @AppStorage("studioConnectionMethod") private var method = Method.nearby
    @State private var input = ""
    @State private var pairingCode = ""
    @State private var discovery = StudioNearbyDiscovery()
    @State private var invitation: StudioNearbyInvite?
    @State private var selectedStudio: StudioNearbyEndpoint?
    @State private var attempt: StudioNearbyAttempt?
    @State private var pendingGrant: StudioNearbyGrant?
    @State private var work: Task<Void, Never>?
    @State private var issue: String?
    @State private var replacement: StudioReplacement?
    @FocusState private var addressFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if isSheet {
                    Button("Done", systemImage: "xmark") { dismiss() }
                        .labelStyle(.iconOnly).buttonStyle(.bordered).frame(maxWidth: .infinity, alignment: .trailing)
                }
                hero
                PhoneHeading(title: "Connect to your studio", detail: method.instruction)
                Picker("Connection method", selection: $method) {
                    ForEach(Method.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .disabled(work != nil)
                selectedInput
                if let issue = issue ?? studio.problem { PhoneProblem(message: issue) }
                if method != .nearby { connectButton }
                #if targetEnvironment(simulator)
                if method == .address {
                    Button("Use the local demo", systemImage: "macbook") {
                        input = "127.0.0.1:18777"
                        connect()
                    }
                }
                #endif
            }.padding(22)
            .onAppear { if input.isEmpty { input = studio.selectedAddress.isEmpty ? initialAddress : studio.selectedAddress } }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(PhoneColor.paper.ignoresSafeArea())
        .onChange(of: method, initial: true) {
            if method != .address { discovery.start() }
            else { discovery.stop() }
            if method != .nearby { attempt = nil; selectedStudio = nil }
        }
        .onChange(of: incomingInvite, initial: true) { receiveInvite() }
        .onChange(of: selectedValue) { replacement = nil; pendingGrant = nil }
        .onDisappear { discovery.stop(); work?.cancel() }
        .alert("Open replacement Studio?", isPresented: Binding(
            get: { replacement != nil }, set: { if !$0 { replacement = nil } }
        ), presenting: replacement) { candidate in
            Button("Open replacement") { connect(confirming: candidate) }
            Button("Cancel", role: .cancel) {}
        } message: { candidate in
            let count = candidate.pendingIDs.count
            Text("This address now opens a different Studio. Your \(count) unsent \(count == 1 ? "edit will" : "edits will") stay on this iPhone. Pair again with the original Studio to sync them.")
        }
    }

    private var selectedValue: String {
        (method == .address ? input : pairingCode).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    @ViewBuilder private var selectedInput: some View {
        if method == .nearby {
            nearbyInput
        } else if let invitation, method == .pair {
            invitePreview(invitation)
        } else {
            connectionInput
        }
    }

    private func invitePreview(_ invite: StudioNearbyInvite) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Label(invite.endpoint.name, systemImage: "desktopcomputer").font(.headline)
                if let host = invite.endpoint.origin.host() {
                    Text(host).font(.footnote).foregroundStyle(.secondary)
                }
            }
            .padding(15).frame(maxWidth: .infinity, alignment: .leading)
            .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
            Button("Use a different invite") { invitation = nil; pendingGrant = nil; issue = nil }
                .disabled(work != nil)
        }
    }

    private var connectButton: some View {
        Button(action: connect) {
            HStack {
                if work != nil { ProgressView().tint(.white) }
                Text(work == nil ? "Connect" : "Connecting…")
                Spacer()
                Image(systemName: "arrow.right")
            }
            .font(.headline).frame(minHeight: 42)
        }
        .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill).buttonBorderShape(.roundedRectangle(radius: 16))
        .disabled(work != nil || studio.opening || (invitation == nil && selectedValue.isEmpty))
    }

    private func receiveInvite() {
        guard let incomingInvite else { return }
        cancelAttempt()
        replacement = nil
        method = .pair
        do { invitation = try StudioNearbyInvite(incomingInvite) }
        catch { invitation = nil; issue = error.localizedDescription }
    }

    @ViewBuilder private var nearbyInput: some View {
        if let attempt {
            VStack(alignment: .leading, spacing: 12) {
                Text(selectedStudio?.name ?? "Nearby Studio").font(.headline)
                Text("Check that this code matches the one on Linux. Choose Codes Match on both devices.")
                    .font(.subheadline).foregroundStyle(.secondary)
                Text(attempt.code)
                    .font(.system(size: 42, weight: .semibold, design: .monospaced))
                    .accessibilityLabel("Comparison code " + attempt.code.map(String.init).joined(separator: " "))
                HStack {
                    Button("Cancel") { cancelAttempt() }
                    Spacer()
                    if work != nil { ProgressView().accessibilityLabel("Waiting for Linux approval") }
                    Button("Codes Match") {
                        runConnection {
                            let grant: StudioNearbyGrant
                            if let pendingGrant { grant = pendingGrant }
                            else { grant = try await attempt.confirm() }
                            try await open(grant)
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(work != nil)
                }
            }
            .padding(15).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
        } else if discovery.endpoints.isEmpty {
            Label(discovery.status ?? "Looking for nearby Studios…", systemImage: "wifi")
                .foregroundStyle(.secondary)
        } else {
            VStack(spacing: 8) {
                ForEach(discovery.endpoints, id: \.origin) { endpoint in
                    Button {
                        selectedStudio = endpoint
                        runConnection {
                            let comparison = try await StudioNearbyAttempt.open(endpoint, deviceName: UIDevice.current.name)
                            try Task.checkCancellation()
                            attempt = comparison
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Label(endpoint.name, systemImage: "desktopcomputer")
                            Spacer()
                            Text("Pair").fontWeight(.semibold)
                        }
                        .padding(14)
                    }
                    .buttonStyle(.plain)
                    .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
                    .disabled(work != nil)
                }
                if work != nil { ProgressView("Contacting Studio…") }
            }
        }
    }

    private var connectionInput: some View {
        Group {
            if method == .address {
                TextField("Studio address", text: $input, prompt: Text("192.168.1.20:18777"))
                    .textContentType(.URL).keyboardType(.URL)
                    .accessibilityLabel("Studio address")
                    .accessibilityIdentifier("studio-address")
            } else {
                HStack {
                    SecureField("Pairing code", text: $pairingCode)
                        .accessibilityLabel("Pairing code")
                    PasteButton(payloadType: String.self) { values in
                        if let value = values.first { pairingCode = value }
                    }
                    .labelStyle(.iconOnly)
                    .accessibilityLabel("Paste pairing code")
                }
            }
        }
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        .submitLabel(.go).focused($addressFocused).onSubmit(connect)
        .padding(15).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(PhoneColor.ink.opacity(0.16)))
    }

    private var hero: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: 30).fill(PhoneColor.selection.gradient)
            StudioSpoolPreview(colorHex: "#c4c4c4", finish: "Matte", fill: 0.83, interactive: true,
                               profileJSON: studio.profileData("bambu-abs"), remainingGrams: 830,
                               motion: .init(reveal: .init(id: "connection", duration: StudioReelMotion.openDuration)),
                               profileID: "bambu-abs")
                .frame(height: 256)
                .padding(.top, 20)
            Text("Lab Studio")
                .font(.system(.title, design: .rounded, weight: .bold))
                .tracking(-1.4).foregroundStyle(PhoneColor.ink).padding(19)
        }
        .frame(height: 270)
        .clipShape(RoundedRectangle(cornerRadius: 30))
    }

    private func connect() {
        connect(confirming: nil)
    }

    private func connect(confirming approval: StudioReplacement?) {
        guard !studio.opening else { return }
        addressFocused = false
        let value = selectedValue
        runConnection {
            if let pendingGrant {
                try await open(pendingGrant, confirming: approval)
            } else if let invitation {
                try await redeem(invitation, confirming: approval)
            } else if method == .pair, let url = URL(string: value), url.scheme?.lowercased() == "labstudio" {
                try await redeem(StudioNearbyInvite(url), confirming: approval)
            } else {
                let address = try await studio.connect(value, confirming: approval)
                try Task.checkCancellation()
                pairingCode = ""
                didConnect(address)
            }
        }
    }

    private func redeem(_ invite: StudioNearbyInvite, confirming approval: StudioReplacement?) async throws {
        let discovered = discovery.endpoints.first { $0.studioID == invite.endpoint.studioID }
        let grant = try await invite.redeem(deviceName: UIDevice.current.name, discovered: discovered)
        try await open(grant, confirming: approval)
    }

    private func open(_ grant: StudioNearbyGrant, confirming approval: StudioReplacement? = nil) async throws {
        try Task.checkCancellation()
        pendingGrant = grant
        let address = try await studio.connect(nearby: grant, confirming: approval)
        try Task.checkCancellation()
        invitation = nil
        pairingCode = ""
        pendingGrant = nil
        didConnect(address)
    }

    private func runConnection(_ operation: @escaping @MainActor () async throws -> Void) {
        guard work == nil else { return }
        issue = nil
        replacement = nil
        work = Task {
            defer { if !Task.isCancelled { work = nil } }
            do { try await operation() }
            catch where Task.isCancelled { return }
            catch let candidate as StudioReplacement {
                issue = candidate.errorDescription
                replacement = candidate
            } catch { issue = error.localizedDescription }
        }
    }

    private func cancelAttempt() {
        work?.cancel()
        work = nil
        attempt = nil
        selectedStudio = nil
        pendingGrant = nil
        issue = nil
    }
}

struct PhoneStudioHub: View {
    @Environment(PhoneStudio.self) private var studio
    let showConnections: () -> Void
    @State private var exported: URL?
    @State private var issue: String?
    @State private var rejectedForRemoval: PhoneStudio.RejectedEdit?
    @State private var conflictForRemoval: StudioMutation?
    @State private var syncIssue: String?
    @State private var resolvingConflict = false

    var body: some View {
        List {
            Section {
                HStack(alignment: .top) {
                    PhoneHeading(title: "Studio tools", detail: studio.demo ? "Demo studio" : studio.online ? "Host connected" : "Offline copy")
                    Image(systemName: studio.online ? "dot.radiowaves.left.and.right" : "wifi.slash")
                        .font(.title3).foregroundStyle(PhoneColor.accent).padding(8)
                }
                .padding(.vertical, 8)
                Button("Connections", systemImage: "link", action: showConnections)
                if studio.usesLegacyHost {
                    Label("Update the Studio host to edit offline and share backups from iPhone.", systemImage: "arrow.triangle.2.circlepath")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if !studio.online, let lastUpdated = studio.lastUpdated {
                    LabeledContent("Copy saved") { Text(lastUpdated, style: .relative) }
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let problem = studio.problem { PhoneProblem(message: problem) }
                if !studio.pending.isEmpty {
                    Label("\(studio.pending.count) pending edits", systemImage: "arrow.triangle.2.circlepath")
                }
            }
            Section("Workshop") {
                NavigationLink { PhoneDevices() } label: { Label("Devices", systemImage: "printer") }
                NavigationLink { PhonePrintQueue() } label: { Label("Print Queue", systemImage: "list.bullet.rectangle") }
                NavigationLink { PhoneInventory(section: .parts) } label: { Label("Parts library", systemImage: "shippingbox") }
                NavigationLink { PhoneSurfaces() } label: { Label("Surface library", systemImage: "square.3.layers.3d") }
                NavigationLink { PhoneInventory(section: .preferences) } label: { Label("Print preferences", systemImage: "slider.horizontal.3") }
            }
            if let conflict = studio.conflict {
                Section("Sync needs attention") {
                    Text(conflict.title)
                    if let reason = studio.conflictReason { PhoneProblem(message: reason) }
                    if let syncIssue { PhoneProblem(message: syncIssue) }
                    Button("Use my edit") { resolve(true, conflict: conflict) }
                        .disabled(resolvingConflict)
                    Button("Use the studio version", role: .destructive) { conflictForRemoval = conflict }
                        .disabled(resolvingConflict)
                }
            }
            if !studio.rejectedEdits.isEmpty {
                Section("Rejected edits") {
                    ForEach(studio.rejectedEdits) { item in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(item.change.title).font(.headline)
                            PhoneProblem(message: item.message)
                            Button("Discard draft", role: .destructive) { rejectedForRemoval = item }
                                .buttonStyle(.borderless)
                        }.padding(.vertical, 4)
                    }
                }
            }
            Section("Data") {
                Button("Refresh Studio", systemImage: "arrow.clockwise") { Task { await studio.refresh(force: true) } }
                Button("Share studio backup", systemImage: "square.and.arrow.up") {
                    Task {
                        do { exported = try await studio.backup() }
                        catch { issue = error.localizedDescription }
                    }
                }
                .disabled(!studio.online || studio.demo || studio.usesLegacyHost)
                if let issue { PhoneProblem(message: issue) }
            }
            Section("Widgets") {
                let studioKey = StudioWidgetSnapshot.scope(studioID: studio.studioID, origin: studio.api?.origin)
                PhoneWidgetStatus(studioKey: studioKey, online: studio.online).id(studioKey)
            }
        }
        .scrollContentBackground(.hidden)
        .background(PhoneColor.paper)
        .navigationTitle("Studio tools")
        .navigationBarTitleDisplayMode(.inline)
        .modifier(PhoneShare(url: $exported))
        .refreshable { await studio.refresh(force: true) }
        .onChange(of: studio.conflict?.id) { syncIssue = nil }
        .confirmationDialog("Use the Studio version?", isPresented: Binding(
            get: { conflictForRemoval != nil }, set: { if !$0 { conflictForRemoval = nil } }
        ), titleVisibility: .visible, presenting: conflictForRemoval) { conflict in
            Button("Discard my edit", role: .destructive) { resolve(false, conflict: conflict) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text("This discards the unsynced edit on this iPhone.") }
        .alert("Discard this unsynced draft?", isPresented: Binding(
            get: { rejectedForRemoval != nil }, set: { if !$0 { rejectedForRemoval = nil } }
        ), presenting: rejectedForRemoval) { item in
            Button("Discard draft", role: .destructive) {
                do { try studio.discardRejected(item.id) }
                catch { issue = error.localizedDescription }
            }
            Button("Cancel", role: .cancel) {}
        } message: { item in Text(item.change.title) }
    }

    private func resolve(_ keep: Bool, conflict: StudioMutation) {
        guard !resolvingConflict, studio.conflict?.id == conflict.id else { return }
        resolvingConflict = true
        syncIssue = nil
        Task {
            defer { resolvingConflict = false }
            guard studio.conflict?.id == conflict.id else { return }
            do { try await studio.resolveConflict(keepEdit: keep) }
            catch {
                if studio.conflict?.id == conflict.id { syncIssue = error.localizedDescription }
            }
        }
    }
}

private struct PhoneWidgetStatus: View {
    let studioKey: String?
    let online: Bool
    @State private var status: StudioWidgetStore.Status?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            switch status {
            case .missingAppGroup:
                Label("App Group not configured", systemImage: "exclamationmark.circle")
                explanation("Choose the same App Group for Lab Studio and StudioWidgets in Xcode, then reinstall.")
            case .groupUnavailable:
                Label("App Group unavailable", systemImage: "lock")
                explanation("Check the App Group and signing for both targets in Xcode, then reinstall.")
            case .awaitingSnapshot:
                Label("Waiting for widget data", systemImage: "clock")
                if online {
                    explanation("Keep Lab Studio open while it refreshes.")
                } else {
                    explanation("Connect to your Studio to send data to widgets.")
                }
            case .published(let date):
                Label("Widget data saved", systemImage: "checkmark.circle")
                LabeledContent("Last saved") { Text(date, format: .dateTime.month(.abbreviated).day().hour().minute()) }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            case nil:
                ProgressView("Checking widget setup")
            }
        }
        .task { status = StudioWidgetStore.status(for: studioKey) }
        .onReceive(NotificationCenter.default.publisher(for: StudioSystemIntegration.widgetSnapshotDidChange)) { _ in
            status = StudioWidgetStore.status(for: studioKey)
        }
    }

    private func explanation(_ message: LocalizedStringKey) -> some View {
        Text(message).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
    }
}
