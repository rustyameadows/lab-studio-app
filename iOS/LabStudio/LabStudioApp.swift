import SwiftUI

@main
struct LabStudioApp: App {
    var body: some Scene {
        WindowGroup {
            PhoneHome()
                .tint(PhoneColor.accent)
                .preferredColorScheme(.light)
        }
    }
}

private enum PhoneTab: String, CaseIterable {
    case library, palettes, bench, studio
}

private struct PhoneHome: View {
    @Environment(\.scenePhase) private var phase
    @AppStorage("studioAddress") private var address = ""
    @State private var studio = PhoneStudio()
    @State private var tab = PhoneTab.library
    @State private var restored = false
    @State private var showConnections = false
    @State private var showDevices = false

    var body: some View {
        Group {
            if studio.hasStudio {
                tabs
            } else {
                PhoneConnectionView(initialAddress: address) { selected in
                    address = selected
                }
            }
        }
        .environment(studio)
        .sheet(isPresented: $showConnections) {
            PhoneConnectionView(initialAddress: address, isSheet: true) { selected in
                address = selected
                showConnections = false
            }
            .environment(studio)
        }
        .onOpenURL { url in
            guard let route = StudioShortcutRoute(url: url) else { return }
            routeTo(route)
        }
        .onReceive(NotificationCenter.default.publisher(for: StudioShortcutRoute.didRequest)) { _ in
            takeShortcut()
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
                if let snapshot = widgetSnapshot, studio.online { await StudioSystemIntegration.publish(snapshot) }
                do { try await Task.sleep(for: .seconds(6)) } catch { return }
            }
        }
        .onChange(of: studio.studioID) { old, new in
            guard old != nil, old != new else { return }
            Task { await StudioSystemIntegration.clear() }
        }
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            NavigationStack { PhoneLibrary() }
                .tabItem { Label("Library", systemImage: "circle.hexagongrid") }.tag(PhoneTab.library)
            NavigationStack { PhonePalettes() }
                .tabItem { Label("Palettes", systemImage: "swatchpalette") }.tag(PhoneTab.palettes)
            NavigationStack { PhoneBench() }
                .tabItem { Label("Bench", systemImage: "square.stack.3d.up") }.tag(PhoneTab.bench)
            NavigationStack {
                PhoneStudioHub(showConnections: { showConnections = true })
                    .navigationDestination(isPresented: $showDevices) { PhoneDevices() }
            }
            .tabItem { Label("Studio", systemImage: "cube.transparent") }.tag(PhoneTab.studio)
            .badge(studio.pending.count)
        }
        .background(PhoneColor.paper)
    }

    private var widgetSnapshot: StudioWidgetSnapshot? {
        guard let date = studio.lastUpdated else { return nil }
        let rows = studio.records("filaments")
        let featured = rows.first.map { StudioWidgetSnapshot.Filament(name: $0.title, colorHex: $0.text("color", fallback: "#557264")) }
        let devices = studio.records("devices")
        let printers = devices.map { printer in
            let state = studio.printerStatus[printer.id] ?? [:]
            let report = state["report"]?.object ?? [:]
            let phase: StudioWidgetSnapshot.Printer.Phase
            switch report["state"]?.string {
            case "RUNNING": phase = .printing
            case "PAUSE", "PAUSED": phase = .paused
            case "IDLE", "FINISH": phase = .idle
            default: phase = state["connection"]?.string == "offline" ? .offline : .unknown
            }
            return StudioWidgetSnapshot.Printer(id: printer.id, name: printer.title, phase: phase,
                                                progress: report["progress"]?.int)
        }
        return StudioWidgetSnapshot(observedAt: date, filamentCount: rows.count, swatchedCount: rows.filter { $0.flag("swatched") }.count,
                                    deviceCount: devices.count, featuredFilament: featured, printers: printers, isDemo: studio.demo)
    }

    private func takeShortcut() {
        if let route = StudioShortcutRoute.takePending() { routeTo(route) }
    }

    private func routeTo(_ destination: StudioShortcutRoute) {
        switch destination {
        case .library: tab = .library
        case .bench: tab = .bench
        case .devices:
            tab = .studio
            showDevices = true
        }
    }
}

private struct PhoneConnectionView: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let initialAddress: String
    var isSheet = false
    let didConnect: (String) -> Void
    @State private var input = ""
    @State private var issue: String?
    @FocusState private var addressFocused: Bool

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if isSheet {
                    Button("Done", systemImage: "xmark") { dismiss() }
                        .labelStyle(.iconOnly).buttonStyle(.bordered).frame(maxWidth: .infinity, alignment: .trailing)
                }
                hero
                PhoneHeading(title: "Connect to your studio", detail: "Enter the address of your Lab Studio host.")
                TextField("Studio address", text: $input, prompt: Text("192.168.1.20:18777"))
                    .textContentType(.URL).keyboardType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .submitLabel(.go).focused($addressFocused).onSubmit(connect)
                    .padding(15).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
                    .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(PhoneColor.ink.opacity(0.16)))
                if let issue = issue ?? studio.problem { PhoneProblem(message: issue) }
                Button(action: connect) {
                    HStack {
                        if studio.opening { ProgressView().tint(.white) }
                        Text(studio.opening ? "Connecting…" : "Connect")
                        Spacer()
                        Image(systemName: "arrow.right")
                    }
                    .font(.headline).frame(minHeight: 42)
                }
                .buttonStyle(.borderedProminent).buttonBorderShape(.roundedRectangle(radius: 16))
                .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || studio.opening)
                #if targetEnvironment(simulator)
                Button("Use the local demo", systemImage: "macbook") {
                    input = "127.0.0.1:18777"
                    connect()
                }
                #endif
            }.padding(22)
            .onAppear { if input.isEmpty { input = studio.selectedAddress.isEmpty ? initialAddress : studio.selectedAddress } }
        }
        .scrollDismissesKeyboard(.interactively)
        .background(PhoneColor.paper.ignoresSafeArea())
    }

    private var hero: some View {
        ZStack(alignment: .topLeading) {
            RoundedRectangle(cornerRadius: 30).fill(PhoneColor.mint.gradient)
            StudioSpoolPreview(colorHex: "#ead567", finish: "Matte", fill: 0.83, interactive: true,
                               profileJSON: studio.profileData("bambu-abs"), remainingGrams: 830)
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
        guard !studio.opening else { return }
        issue = nil
        addressFocused = false
        Task {
            do { didConnect(try await studio.connect(input)) }
            catch { issue = error.localizedDescription }
        }
    }
}

struct PhoneStudioHub: View {
    @Environment(PhoneStudio.self) private var studio
    let showConnections: () -> Void
    @State private var exported: URL?
    @State private var issue: String?

    var body: some View {
        List {
            Section {
                HStack(alignment: .top) {
                    PhoneHeading(title: "Studio", detail: studio.demo ? "Demo studio" : studio.online ? "Host connected" : "Offline copy")
                    Image(systemName: studio.online ? "dot.radiowaves.left.and.right" : "wifi.slash")
                        .font(.title3).foregroundStyle(PhoneColor.accent).padding(8)
                }
                .padding(.vertical, 8)
                Button("Connections", systemImage: "link", action: showConnections)
                if let problem = studio.problem { PhoneProblem(message: problem) }
                if !studio.pending.isEmpty {
                    Label("\(studio.pending.count) pending edits", systemImage: "arrow.triangle.2.circlepath")
                }
            }
            Section("Workshop") {
                NavigationLink { PhoneDevices() } label: { Label("Devices", systemImage: "printer") }
                NavigationLink { PhoneInventory(section: .parts) } label: { Label("Parts library", systemImage: "shippingbox") }
                NavigationLink { PhoneSurfaces() } label: { Label("Surface library", systemImage: "square.3.layers.3d") }
                NavigationLink { PhoneInventory(section: .preferences) } label: { Label("Print preferences", systemImage: "slider.horizontal.3") }
            }
            if let conflict = studio.conflict {
                Section("Sync needs attention") {
                    Text(conflict.title)
                    Button("Use my edit") { resolve(true) }
                    Button("Use the studio version", role: .destructive) { resolve(false) }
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
                .disabled(!studio.online || studio.demo)
                if let issue { PhoneProblem(message: issue) }
            }
        }
        .scrollContentBackground(.hidden)
        .background(PhoneColor.paper)
        .navigationBarTitleDisplayMode(.inline)
        .modifier(PhoneShare(url: $exported))
        .refreshable { await studio.refresh(force: true) }
    }

    private func resolve(_ keep: Bool) {
        Task {
            do { try await studio.resolveConflict(keepEdit: keep) }
            catch { issue = error.localizedDescription }
        }
    }
}
