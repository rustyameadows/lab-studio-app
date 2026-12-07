import AppKit
import SwiftUI

enum StudioPage: String, Identifiable, CaseIterable {
    case library, catalog, parts, palettes, surfaces, bench, devices, preferences, design

    var id: String { rawValue }
    var title: String {
        switch self {
        case .library: "Filament library"
        case .catalog: "Filament catalog"
        case .parts: "Parts library"
        case .palettes: "Palettes"
        case .surfaces: "Surface library"
        case .bench: "Swatch bench"
        case .devices: "Devices"
        case .preferences: "Print preferences"
        case .design: "Design"
        }
    }

    var symbol: String {
        switch self {
        case .library: "circle.hexagongrid"
        case .catalog: "swatchpalette"
        case .parts: "shippingbox"
        case .palettes: "paintpalette"
        case .surfaces: "square.3.layers.3d"
        case .bench: "square.stack.3d.up"
        case .devices: "printer"
        case .preferences: "slider.horizontal.3"
        case .design: "cube.transparent"
        }
    }

    var collection: String? {
        switch self {
        case .library: "filaments"
        case .parts, .palettes, .devices, .preferences: rawValue
        default: nil
        }
    }

    var webRoute: String { self == .catalog ? "library/catalog" : rawValue }
}

@main
struct LabStudioApp: App {
    @NSApplicationDelegateAdaptor(StudioApplicationDelegate.self) private var applicationDelegate
    @State private var studio = StudioWorkspace()
    @StateObject private var updates = StudioUpdates()
    @State private var menuMonitor = StudioMenuMonitor()
    @State private var page: StudioPage? = .library
    @State private var showingConnections = false
    @State private var confirmingDefaultStudio = false
    @AppStorage(StudioMenuPreference.key) private var showPrinterMenu = true
    @AppStorage("useNativeWorkspaces") private var nativeWorkspaces = false

    var body: some Scene {
        Window("Lab Studio", id: "studio") {
            StudioWindow(studio: studio, menuMonitor: menuMonitor, page: $page, nativeWorkspaces: $nativeWorkspaces,
                         showingConnections: $showingConnections, confirmingDefaultStudio: $confirmingDefaultStudio)
                .frame(minWidth: 500, minHeight: 585)
        }
        .defaultSize(width: 1280, height: 800)
        .commands {
            CommandGroup(after: .appInfo) {
                Button("Check for Updates…") { updates.checkForUpdates() }
                    .disabled(!updates.canUseCheckCommand)
            }
            CommandMenu("Studio") {
                ForEach(Array(StudioPage.allCases.enumerated()), id: \.element.id) { index, destination in
                    Button(destination.title) { page = destination }
                        .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: [.command])
                }
                Divider()
                Toggle("Native workspaces", isOn: $nativeWorkspaces)
                Button("Connections…") { showingConnections = true }
                    .disabled(studio.opening)
                Button("Back up studio…") { Task { await StudioArchive.export(from: studio) } }
                    .disabled(!studio.online || studio.demo)
                Button("Import studio backup…") {
                    Task {
                        let previous = studio.connectionID
                        await StudioArchive.importBackup(into: studio)
                        if studio.connectionID != previous, studio.usingImportedStudio, studio.hasStudio {
                            StudioConnectionStartup.rememberLocal()
                        }
                    }
                }
                .disabled(studio.opening)
                Button("Open Default Studio on This Mac…") { confirmingDefaultStudio = true }
                    .disabled(studio.opening)
                Button("Refresh Studio") { Task { await studio.refresh(force: true) } }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(!studio.canRefresh)
            }
        }

        Settings {
            Form {
                Toggle("Show printers in the menu bar", isOn: $showPrinterMenu)
                Section("Software updates") {
                    Toggle("Automatically check for updates", isOn: Binding(
                        get: { updates.automaticallyChecksForUpdates },
                        set: { updates.setAutomaticChecks($0) }
                    ))
                    .disabled(!updates.isAvailable)
                    if !updates.isAvailable {
                        Text("This build uses manual updates.")
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .formStyle(.grouped)
            .frame(width: 400, height: 220)
            .onChange(of: showPrinterMenu) {
                if showPrinterMenu { Task { await menuMonitor.refreshRows(studio) } }
            }
        }

        MenuBarExtra("Lab Studio", systemImage: "printer", isInserted: $showPrinterMenu) {
            StudioMenu(studio: studio, monitor: menuMonitor, page: $page)
        }
    }
}

private enum StudioRemoteConnection {
    case nearby(StudioNearbyGrant)
    case ssh(StudioSSHProfile)
    case address(URL)

    var title: String {
        switch self {
        case .nearby(let grant): grant.endpoint.name
        case .ssh(let profile):
            "Linux Studio · " + (profile.target.split(separator: "@").last.map(String.init) ?? "SSH")
        case .address(let url):
            "Studio at " + (url.host() ?? "127.0.0.1") + ":" + String(url.port ?? 8765)
        }
    }
}

private struct DesignChromeLayout {
    static let groupHeight: CGFloat = 33

    let compact: Bool
    let toolbarHeight = StudioDesignInspectorBridge.toolbarHeight
    var gap: CGFloat { compact ? 10 : 16 }
    var edgeInset: CGFloat { compact ? 12 : 21 }
    var inspectorWidth: CGFloat { compact ? 302 : 326 }
    var inspectorTop: CGFloat { (toolbarHeight + Self.groupHeight) / 2 + gap }
}

private struct StudioWindow: View {
    private enum ConnectionMethod: String, CaseIterable {
        case nearby = "Nearby Studios"
        case ssh = "Linux over SSH"
        case address = "Local Address"
    }

    var studio: StudioWorkspace
    var menuMonitor: StudioMenuMonitor
    @Binding var page: StudioPage?
    @Binding var nativeWorkspaces: Bool
    @Binding var showingConnections: Bool
    @Binding var confirmingDefaultStudio: Bool
    @State private var confirmingLocalStudio = false
    @State private var confirmingReplacement = false
    @State private var requestLocalAfterSheet = false
    @State private var rememberAfterReconnect: UUID?
    @State private var address = ""
    @State private var connectionMethod = ConnectionMethod.nearby
    @State private var nearbyDiscovery = StudioNearbyDiscovery()
    @State private var savedNearby: StudioNearbyGrant?
    @State private var nearbySetupIssue: String?
    @State private var sshTarget = ""
    @State private var sshPort = 22
    @State private var servicePort = 8765
    @State private var sshIdentity = ""
    @State private var sshHostKeys = ""
    @State private var showConflict = false
    @State private var webOrigin: URL?
    @State private var webConnection: UUID?
    @State private var lastWebPage: StudioPage = .library
    @State private var workOffline = false
    @State private var designInspector = StudioDesignInspectorBridge()
    @State private var showingCanvasSettings = false
    @AppStorage("showMacDesignInspector") private var showDesignInspector = true
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(StudioConnectionStartup.addressKey) private var lastAddress = ""
    @AppStorage(StudioConnectionStartup.sshKey) private var lastSSH = Data()
    @AppStorage(StudioConnectionStartup.remoteMethodKey) private var lastRemoteMethod = ""

    private var savedSSH: StudioSSHProfile? {
        try? JSONDecoder().decode(StudioSSHProfile.self, from: lastSSH)
    }

    private var rememberedRemote: StudioRemoteConnection? {
        if lastRemoteMethod == "nearby" { return savedNearby.map(StudioRemoteConnection.nearby) }
        let savedAddress = (try? StudioAPI.loopbackAddress(lastAddress)).map(StudioRemoteConnection.address)
        if lastRemoteMethod == "address", let savedAddress { return savedAddress }
        return savedSSH.map(StudioRemoteConnection.ssh) ?? savedAddress
    }

    private var currentRemote: StudioRemoteConnection? {
        guard studio.mode == .connected else { return nil }
        if let grant = studio.nearbyGrant { return .nearby(grant) }
        if let profile = studio.sshProfile { return .ssh(profile) }
        return studio.api.map { .address($0.origin) }
    }

    private var studioTitle: String {
        if studio.demo { return "Demo Studio" }
        if let currentRemote { return currentRemote.title }
        switch studio.mode {
        case .local: return studio.usingImportedStudio ? "Imported Studio on This Mac" : "Studio on This Mac"
        case .connected: return "Connected Studio"
        case .demo: return "Demo Studio"
        case nil: return "Lab Studio"
        }
    }

    var body: some View {
        Group {
            if studio.hasStudio {
                openedStudio
            } else {
                welcome
            }
        }
        .sheet(isPresented: $showingConnections, onDismiss: {
            if requestLocalAfterSheet {
                requestLocalAfterSheet = false
                confirmingLocalStudio = true
            }
        }) {
            connectSheet.onAppear { loadConnectionSettings() }
        }
        .sheet(isPresented: $showConflict) {
            StudioConflictView(studio: studio)
        }
        .alert("Open Studio on This Mac?", isPresented: $confirmingLocalStudio) {
            Button("Cancel", role: .cancel) { }
            Button("Open on This Mac") { Task { await open(.local) } }
        } message: {
            Text("This opens the separate library and printer records on your Mac. Queued edits stay with the Studio where you made them.")
        }
        .alert("Open the default Studio on this Mac?", isPresented: $confirmingDefaultStudio) {
            Button("Cancel", role: .cancel) { }
            Button("Open Default Studio") {
                UserDefaults.standard.removeObject(forKey: StudioArchive.localDatabasePreference)
                Task { await open(.local) }
            }
        } message: {
            Text("This opens this Mac’s default library and printer records. The imported copy stays saved on this Mac.")
        }
        .alert("Open a different Studio at this address?", isPresented: $confirmingReplacement) {
            Button("Cancel", role: .cancel) { }
            Button("Open Different Studio") {
                guard let currentRemote else { return }
                Task { await open(.connected, remote: currentRemote, acceptReplacement: true) }
            }
        } message: {
            Text("The Studio at this address has changed. Opening it replaces the offline copy stored for this connection.")
        }
        .onChange(of: studio.connectionID) {
            if webConnection != studio.connectionID { webOrigin = nil }
            if rememberAfterReconnect != studio.connectionID { rememberAfterReconnect = nil }
            workOffline = false
            designInspector.reset()
            showingCanvasSettings = false
        }
        .onChange(of: studio.online, initial: true) {
            rememberWebConnection()
            if studio.online, rememberAfterReconnect == studio.connectionID, let currentRemote {
                rememberChoice(.connected, remote: currentRemote)
                rememberAfterReconnect = nil
            }
        }
        .onChange(of: studio.api?.origin) { rememberWebConnection() }
        .onChange(of: studio.nearbyGrant) { _, grant in
            if let grant, lastRemoteMethod == "nearby", savedNearby?.deviceID == grant.deviceID,
               savedNearby?.endpoint.origin != grant.endpoint.origin {
                rememberChoice(.connected, remote: .nearby(grant))
            }
        }
        .onChange(of: nearbyDiscovery.endpoints) { _, endpoints in
            studio.noteDiscoveredStudio(endpoints)
        }
        .onChange(of: page) {
            if page != .devices { studio.printerNavigation = nil }
        }
        .task {
            menuMonitor.start(studio: studio) {
                let arguments = ProcessInfo.processInfo.arguments
                if lastRemoteMethod == "nearby" {
                    do { savedNearby = try StudioNearbyCredentials.load() }
                    catch { nearbySetupIssue = error.localizedDescription }
                    if savedNearby != nil { nearbyDiscovery.start() }
                }
                if arguments.contains("--pair-nearby") {
                    showingConnections = true
                } else if arguments.contains("--demo") { await open(.demo, remember: false) }
                else if let target = argument("--ssh-target", in: arguments) {
                    let profile = StudioSSHProfile(
                        target: target, sshPort: argument("--ssh-port", in: arguments).flatMap(Int.init) ?? 22,
                        servicePort: argument("--studio-port", in: arguments).flatMap(Int.init) ?? 8765,
                        identityFile: argument("--ssh-identity", in: arguments) ?? "",
                        knownHostsFile: argument("--ssh-known-hosts", in: arguments) ?? ""
                    )
                    await open(.connected, remote: .ssh(profile), remember: arguments.contains("--remember"))
                } else if let requested = argument("--connect", in: arguments) {
                    if let url = try? StudioAPI.loopbackAddress(requested) {
                        await open(.connected, remote: .address(url), remember: false)
                    } else {
                        address = requested
                        await studio.open(.connected, address: requested)
                    }
                } else {
                    switch StudioConnectionStartup.resumeMode(hasRememberedRemote: rememberedRemote != nil) {
                    case .connected:
                        if let rememberedRemote { await open(.connected, remote: rememberedRemote) }
                    case .local:
                        await open(.local)
                    default:
                        break
                    }
                }
            }
            if studio.mode != nil {
                await studio.refresh()
                await menuMonitor.refreshRows(studio)
            }
        }
    }

    private var openedStudio: some View {
        VStack(spacing: 0) {
            if !hasDesignChrome {
                studioStatus
                Divider()
            }
            if !studio.online && !studio.opening {
                connectionBanner
                Divider()
            }
            workspaceView
        }
        .navigationTitle("Lab Studio")
    }

    private var hasDesignChrome: Bool { page == .design && !workOffline && designInspector.state != nil }

    private var studioStatus: some View {
        HStack(spacing: 12) {
            Label(studioTitle, systemImage: studio.mode == .local ? "desktopcomputer" : studio.demo ? "flask" : "externaldrive.connected.to.line.below")
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .help(studioTitle)
            Spacer(minLength: 0)
            if studio.opening || studio.reconnecting {
                ProgressView().controlSize(.small)
                Text(studio.opening ? "Opening…" : "Reconnecting…")
            } else if studio.online {
                Text(studio.demo ? "Sample data" : studio.mode == .local ? "Saved on this Mac" : "Connected")
            } else {
                Label(studio.hasOfflineCopy ? "Offline copy" : "Offline", systemImage: "wifi.slash")
            }
            if !studio.pending.isEmpty { Text("\(studio.pending.count) pending") }
            Button("Connections…") { showingConnections = true }
                .disabled(studio.opening)
        }
        .font(.caption)
        .padding(.horizontal, 15)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private var workspaceView: some View {
        let current = page ?? .library
        let requestedPrinter = current == .devices ? studio.printerNavigation : nil
        let origin = if studio.online { studio.api?.origin } else if webConnection == studio.connectionID { webOrigin } else { nil as URL? }
        let showNative = workOffline || origin == nil || (nativeWorkspaces && current != .design)
        let design = !showNative && current == .design ? designInspector.state : nil
        return GeometryReader { geometry in
            let chrome = DesignChromeLayout(compact: geometry.size.width < 760)
            let reserveWidth = design != nil && showDesignInspector && !chrome.compact ? Int(chrome.inspectorWidth + 30) : 0
            let panelHeight = max(0, min(geometry.size.height - chrome.inspectorTop - chrome.edgeInset, 654))
            let canvasLayout = StudioDesignInspectorBridge.CanvasLayout(
                inset: reserveWidth, dark: colorScheme == .dark, showInspector: showDesignInspector
            )
            ZStack(alignment: .top) {
                if let origin {
                    webWorkspace(origin, current: current, requestedPrinter: requestedPrinter, showNative: showNative)
                }
                if let design {
                    let inspectorVisible = showDesignInspector && !design.modal && !design.slicing
                    designPanel(design, width: chrome.inspectorWidth, height: panelHeight)
                        .padding(.top, chrome.inspectorTop)
                        .padding(.trailing, chrome.edgeInset)
                        .frame(maxWidth: .infinity, alignment: .topTrailing)
                        .opacity(inspectorVisible ? 1 : 0)
                        .allowsHitTesting(inspectorVisible)
                        .accessibilityHidden(!inspectorVisible)
                    if !design.slicing && !design.status.isEmpty {
                        designStatus(design.status)
                            .padding(22)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
                            .allowsHitTesting(false)
                    }
                    designToolbar(design, layout: chrome)
                        .opacity(design.modal ? 0 : 1)
                        .allowsHitTesting(!design.modal)
                        .accessibilityHidden(design.modal)
                }
                if showNative {
                    native(current)
                        .overlay(alignment: .bottomTrailing) {
                            if workOffline && !nativeWorkspaces && studio.online && origin != nil {
                                Button("Return to Studio view") {
                                    page = lastWebPage
                                    workOffline = false
                                }
                                .padding(12)
                                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
                                .padding(16)
                            }
                        }
                }
            }
            .onChange(of: canvasLayout, initial: true) { _, layout in
                designInspector.updateCanvas(layout)
            }
            .onChange(of: design?.modal) { _, modal in
                if modal != false { showingCanvasSettings = false }
            }
        }
    }

    private func webWorkspace(_ origin: URL, current: StudioPage, requestedPrinter: StudioPrinterNavigation?,
                              showNative: Bool) -> some View {
        StudioWebWorkspace(origin: origin, route: requestedPrinter?.route ?? current.webRoute, demo: studio.demo,
                           online: studio.online, active: !showNative, studioID: studio.studioID,
                           navigationRequestID: requestedPrinter?.requestID,
                           nearbyAPI: studio.nearbyGrant == nil ? nil : studio.api,
                           onNearbySessionFailure: { studio.reportNearbySessionFailure($0, origin: origin) },
                           designInspector: designInspector) { route in
            guard !showNative, studio.online else { return }
            if let destination = StudioPage.allCases.first(where: { $0.webRoute == route }) {
                if destination == .devices { studio.printerNavigation = nil }
                lastWebPage = destination
                page = destination
            }
        }
        .id(studio.connectionID)
        .opacity(showNative ? 0 : 1)
        .allowsHitTesting(!showNative && studio.online)
        .accessibilityHidden(showNative || !studio.online)
    }

    private func designPanel(_ state: StudioDesignInspectorState, width: CGFloat, height: CGFloat) -> some View {
        let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        let filamentColors = Dictionary(studio.records("filaments").compactMap { record in
            record.fields["color"]?.string.map { (record.id, $0) }
        }, uniquingKeysWith: { first, _ in first })
        let inspector = StudioDesignInspector(state: state, maxHeight: height, filamentColors: filamentColors,
                                             adjustContinuously: { id, value in
            designInspector.send(id, value: value, continuously: true)
        }) { id, value in
            designInspector.send(id, value: value)
        }
        return designSurface(inspector.frame(width: width), in: shape)
            .disabled(state.modal || !studio.online)
    }

    private func designToolbar(_ state: StudioDesignInspectorState, layout: DesignChromeLayout) -> some View {
        HStack(spacing: layout.gap) {
            designToolGroup {
                designTool("design-library", icon: "chevron.left", in: state)
                designTool("object-library", icon: "square.grid.2x2", in: state, showLabel: !layout.compact)
                designTool("saved-designs", icon: "square.stack", in: state)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(state.title).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                Text(studio.demo ? "Demo Studio · \(state.detail)" : state.detail)
                    .font(.system(size: 10.5)).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 4)
            designToolGroup {
                if !state.slicing {
                    designTool("design-undo", icon: "arrow.uturn.backward", in: state)
                    designTool("design-redo", icon: "arrow.uturn.forward", in: state)
                }
                designTool("design-fit", icon: "arrow.up.left.and.arrow.down.right", in: state)
            }
            if let pattern = state.canvasPattern, let background = state.canvasColor {
                designToolGroup {
                    if !state.slicing {
                        designTool("design-show-all", icon: "viewfinder", in: state)
                        designTool("design-regions", icon: "square.dashed", in: state)
                    }
                    designTool("design-slice", icon: "square.3.layers.3d", in: state, showLabel: !layout.compact)
                    Button { showingCanvasSettings.toggle() } label: {
                        Label("Canvas Settings", systemImage: "slider.horizontal.3")
                            .labelStyle(.iconOnly)
                            .frame(width: 32, height: 29)
                            .contentShape(.capsule)
                    }
                    .modifier(StudioDesignHover(radius: 14))
                    .help("Canvas Settings")
                    .disabled(state.modal || !studio.online)
                    .popover(isPresented: $showingCanvasSettings, arrowEdge: .bottom) {
                        canvasSettings(background: background, pattern: pattern, orbit: state.canvasOrbit)
                            .environment(\.colorScheme, colorScheme)
                    }
                }
            }
            designToolGroup {
                Button { showingConnections = true } label: {
                    Label("Connections", systemImage: studio.online ? "link" : "wifi.slash")
                        .labelStyle(.iconOnly)
                        .frame(width: 32, height: 29)
                        .contentShape(.capsule)
                }
                .modifier(StudioDesignHover(radius: 14))
                .help(studioTitle)
                .disabled(state.modal || studio.opening)
                Button { showDesignInspector.toggle() } label: {
                    Label(showDesignInspector ? "Hide Inspector" : "Show Inspector", systemImage: "sidebar.right")
                        .labelStyle(.iconOnly)
                        .foregroundStyle(showDesignInspector ? Color.accentColor : Color.primary)
                        .frame(width: 32, height: 29)
                        .contentShape(.capsule)
                }
                .modifier(StudioDesignHover(radius: 14))
                .help(showDesignInspector ? "Hide Inspector" : "Show Inspector")
                .accessibilityAddTraits(showDesignInspector ? .isSelected : [])
                .disabled(state.modal)
            }
        }
        .buttonStyle(.borderless)
        .font(.system(size: 12, weight: .medium))
        .padding(.horizontal, layout.edgeInset)
        .frame(height: layout.toolbarHeight)
        .environment(\.colorScheme, toolbarColorScheme(for: state))
    }

    private func toolbarColorScheme(for state: StudioDesignInspectorState) -> ColorScheme {
        guard let hex = state.canvasColor?.lowercased(), hex != StudioDesignInspectorBridge.defaultCanvasColor,
              let rgb = NSColor(Color(studioHex: hex)).usingColorSpace(.sRGB) else { return colorScheme }
        func linear(_ component: CGFloat) -> CGFloat {
            component <= 0.04045 ? component / 12.92 : pow((component + 0.055) / 1.055, 2.4)
        }
        let luminance = 0.2126 * linear(rgb.redComponent) + 0.7152 * linear(rgb.greenComponent)
            + 0.0722 * linear(rgb.blueComponent)
        return luminance < 0.179 ? .dark : .light
    }

    private func designToolGroup<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        let group = HStack(spacing: 1, content: content)
            .padding(.horizontal, 5)
            .frame(height: DesignChromeLayout.groupHeight)
        return designSurface(group, in: Capsule())
    }

    @ViewBuilder private func designSurface<Content: View, Surface: InsettableShape>(
        _ content: Content, in shape: Surface
    ) -> some View {
        if #available(macOS 26, *), !reduceTransparency {
            content.glassEffect(.regular, in: shape)
        } else {
            content.background {
                if reduceTransparency {
                    shape.fill(Color(nsColor: .controlBackgroundColor))
                } else {
                    shape.fill(.regularMaterial)
                }
            }
            .overlay { shape.strokeBorder(.primary.opacity(0.12)).allowsHitTesting(false) }
            .shadow(color: .black.opacity(0.15), radius: 12, x: 0, y: 5)
        }
    }

    @ViewBuilder private func designTool(_ id: String, icon: String, in state: StudioDesignInspectorState,
                                        showLabel: Bool = false) -> some View {
        if let action = state.toolbar.first(where: { $0.id == id }) {
            Button { designInspector.send(id) } label: {
                Group {
                    if showLabel {
                        Label(action.label, systemImage: icon).padding(.horizontal, 8).frame(height: 29)
                    } else {
                        Label(action.label, systemImage: icon).labelStyle(.iconOnly).frame(width: 32, height: 29)
                    }
                }
                .contentShape(.capsule)
            }
            .modifier(StudioDesignHover(radius: 14))
            .foregroundStyle(action.selected ? Color.accentColor : Color.primary)
            .accessibilityAddTraits(action.selected ? .isSelected : [])
            .help(id == "design-regions" ? (action.selected ? "Hide Region Outlines" : "Show Region Outlines") : action.label)
            .disabled(action.disabled || state.modal || !studio.online)
        }
    }

    private func canvasSettings(background: String, pattern: StudioDesignInspectorState.Control, orbit: String?) -> some View {
        let usingSystem = background.lowercased() == StudioDesignInspectorBridge.defaultCanvasColor
        return VStack(alignment: .leading, spacing: 14) {
            Text("Canvas").font(.headline).accessibilityAddTraits(.isHeader)
            HStack {
                Text("Background").font(.callout)
                Spacer()
                if usingSystem { Text("System").font(.caption).foregroundStyle(.secondary) }
                ColorPicker("Background color", selection: Binding(
                    get: {
                        if usingSystem {
                            return Color(studioHex: colorScheme == .dark ? "#343944" : "#e7eaf0")
                        }
                        return Color(studioHex: background)
                    },
                    set: { color in
                        guard let rgb = NSColor(color).usingColorSpace(.sRGB) else { return }
                        let channels = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent].map {
                            Int((min(1, max(0, $0)) * 255).rounded())
                        }
                        let hex = String(format: "#%02X%02X%02X", channels[0], channels[1], channels[2])
                        designInspector.send("canvas-color", value: hex)
                    }
                ), supportsOpacity: false)
                .labelsHidden()
            }
            Picker("Background pattern", selection: Binding(
                get: { pattern.value }, set: { designInspector.send(pattern.id, value: $0) }
            )) {
                ForEach(pattern.options) { option in Text(option.title).tag(option.id) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            if let orbit {
                HStack {
                    Text("Orbit").font(.callout)
                    Spacer()
                    Picker("Orbit", selection: Binding(
                        get: { orbit }, set: { designInspector.send("canvas-orbit", value: $0) }
                    )) {
                        Text("Assisted").tag("assisted")
                        Text("Free").tag("free")
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .frame(width: 148)
                }
            }
            Divider()
            HStack {
                Button("Reset View") {
                    designInspector.send("design-fit")
                    showingCanvasSettings = false
                }
                Spacer()
                if !usingSystem {
                    Button("Use System Background") {
                        designInspector.send("canvas-color", value: StudioDesignInspectorBridge.defaultCanvasColor)
                    }
                }
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(16)
        .frame(width: 258)
    }

    private func designStatus(_ message: String) -> some View {
        HStack(spacing: 8) {
            if message == "Updating model…" { ProgressView().controlSize(.small) }
            Text(message).font(.caption).lineLimit(2)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(.regularMaterial, in: .capsule)
        .accessibilityAddTraits(.updatesFrequently)
    }

    private func rememberWebConnection() {
        guard studio.online, let origin = studio.api?.origin else { return }
        webOrigin = origin
        webConnection = studio.connectionID
    }

    private var connectionBanner: some View {
        HStack(alignment: .center, spacing: 14) {
            connectionProblem
            Spacer(minLength: 0)
            if studio.hasOfflineCopy, !workOffline, !nativeWorkspaces, webOrigin != nil {
                Button("Work Offline") {
                    lastWebPage = page ?? .library
                    workOffline = true
                }
            }
            retryButtons
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 10)
        .background(.bar)
    }

    private var connectionProblem: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(studio.changedStudio ? "A different Studio answered" : studio.hasStudio ? "Connection lost" : "Couldn’t open \(studioTitle)")
                .font(.subheadline.weight(.semibold))
            Text(recoveryMessage)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if let problem = studio.problem, !studio.changedStudio {
                DisclosureGroup("Connection details") {
                    Text(problem)
                        .font(.caption)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .font(.caption)
            }
        }
    }

    private var recoveryMessage: String {
        if studio.changedStudio {
            return "This address now points to a different Studio. Reconnect to the original Studio to sync its edits."
        }
        if studio.hasOfflineCopy {
            return studio.mode == .local
                ? "You’re viewing the last saved copy on this Mac."
                : "You can use the offline copy. Pending edits sync when this Studio reconnects."
        }
        if studio.sshProfile != nil {
            return "Check that the Linux computer is awake and reachable, and that Lab Studio is running there."
        }
        if studio.mode == .connected {
            return "This address is on your Mac. If it forwards to Linux, restart the SSH tunnel or set up Linux over SSH in Connections."
        }
        return "Retry to open the same Studio."
    }

    @ViewBuilder private var retryButtons: some View {
        if studio.canRefresh {
            Button("Retry Connection") { Task { await studio.refresh(force: true) } }
                .disabled(studio.reconnecting)
                .buttonStyle(.borderedProminent)
        }
        if studio.changedStudio, studio.pending.isEmpty, currentRemote != nil {
            Button("Open Different Studio…") { confirmingReplacement = true }
        }
    }

    private func native(_ current: StudioPage) -> some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Button { page = .library } label: {
                    Text("Lab Studio").font(.custom("Helvetica Neue", size: 28).bold())
                        .tracking(-2.15)
                }
                .buttonStyle(.plain)
                .padding(.leading, 9)
                .accessibilityLabel("Lab Studio home")
                VStack(alignment: .leading, spacing: 2) {
                    ForEach([StudioPage.library, .surfaces, .parts, .design, .palettes, .bench, .devices, .preferences]) { destination in
                        let active = current == destination || (destination == .library && current == .catalog)
                        Button { page = destination } label: {
                            Label(destination.title, systemImage: destination.symbol)
                                .font(.custom("Helvetica Neue", size: 14).weight(.medium))
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 10)
                                .frame(height: 42, alignment: .leading)
                                .foregroundStyle(active ? .white : .black)
                                .background(active ? Color.black : Color.clear)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
                .padding(.top, 48)
                Spacer(minLength: 15)
                if studio.conflict != nil {
                    Button("Review pending edit") { showConflict = true }
                        .buttonStyle(.plain).padding(.top, 6)
                }
            }
            .padding(.horizontal, 17)
            .padding(.top, 33)
            .padding(.bottom, 18)
            .frame(width: 209, alignment: .topLeading)
            .frame(maxHeight: .infinity, alignment: .topLeading)
            Rectangle().fill(.black).frame(width: 1)
            Group {
                if current == .design {
                    ContentUnavailableView("Connect to use Design", systemImage: "cube.transparent",
                                           description: Text("Design uses the geometry engine on your Studio host."))
                } else {
                    NativeStudioPage(page: current, studio: studio, openCatalog: { page = .catalog }).id(current)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(.white)
        .foregroundStyle(.black)
        .environment(\.colorScheme, .light)
        .navigationTitle("Lab Studio")
    }

    private var welcome: some View {
        VStack(alignment: .leading, spacing: 19) {
            Image(systemName: "square.stack.3d.forward.dottedline")
                .font(.system(size: 42, weight: .light))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text("Lab Studio").font(.system(size: 50, weight: .semibold, design: .default))
                .tracking(-2.4)
            Text("Your filament, hardware, and print bench in one studio.")
                .font(.title3)
                .foregroundStyle(.secondary)
            if studio.opening {
                HStack(spacing: 10) { ProgressView().controlSize(.small); Text("Opening \(studioTitle)…") }
            } else {
                if studio.mode != nil, studio.problem != nil {
                    connectionProblem
                }
                HStack(spacing: 9) {
                    if studio.mode != nil, studio.problem != nil {
                        retryButtons
                        Button("Connections…") { showingConnections = true }
                    } else if let rememberedRemote {
                        Button("Open Remembered Studio") { Task { await open(.connected, remote: rememberedRemote) } }
                            .buttonStyle(.borderedProminent)
                            .keyboardShortcut(.defaultAction)
                        Button("Connections…") { showingConnections = true }
                    } else {
                        Button("Connect to a Studio…") { showingConnections = true }
                            .buttonStyle(.borderedProminent)
                            .keyboardShortcut(.defaultAction)
                    }
                }
                .controlSize(.large)
                if studio.mode == nil, let rememberedRemote {
                    Text(rememberedRemote.title).font(.subheadline).foregroundStyle(.secondary)
                }
                HStack(spacing: 16) {
                    Button("Open on This Mac…") { confirmingLocalStudio = true }
                    Button("Try the Demo") { Task { await open(.demo, remember: false) } }
                }
            }
        }
        .frame(maxWidth: 650, alignment: .leading)
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var connectSheet: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Connect to a Studio").font(.title2.bold())
            Picker("Connection", selection: $connectionMethod) {
                ForEach(ConnectionMethod.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented)
            if connectionMethod == .nearby {
                StudioNearbyConnectView(discovery: nearbyDiscovery, connect: connectNearby)
                if let nearbySetupIssue { Text(nearbySetupIssue).font(.callout).foregroundStyle(.secondary) }
            } else if connectionMethod == .ssh {
                Text("Open the Lab Studio library and printer records stored on your Linux computer.")
                    .foregroundStyle(.secondary)
                TextField("SSH login", text: $sshTarget, prompt: Text("username@hostname"))
                    .textFieldStyle(.roundedBorder)
                HStack {
                    TextField("SSH port", value: $sshPort, format: .number.grouping(.never))
                    TextField("Studio port", value: $servicePort, format: .number.grouping(.never))
                }.textFieldStyle(.roundedBorder)
                HStack {
                    Button("Choose SSH Identity…") { selectSSHFile(for: $sshIdentity) }
                    if !sshIdentity.isEmpty { Text(URL(filePath: sshIdentity).lastPathComponent).lineLimit(1) }
                }
                HStack {
                    Button("Choose Trusted Host Keys…") { selectSSHFile(for: $sshHostKeys) }
                    if !sshHostKeys.isEmpty { Text(URL(filePath: sshHostKeys).lastPathComponent).lineLimit(1) }
                }
                Text("Lab Studio uses your existing SSH identity and trusted host keys by default.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Text("Use the address of a running Studio or SSH tunnel on this Mac. For a Studio running on Linux, the tunnel must already be open.")
                    .foregroundStyle(.secondary)
                TextField("Studio address", text: $address, prompt: Text("http://127.0.0.1:8765"))
                    .textFieldStyle(.roundedBorder)
                if !address.isEmpty, (try? StudioAPI.loopbackAddress(address)) == nil {
                    Text("Enter a localhost address with its port. Use Linux over SSH to enter the Linux computer’s address.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Divider()
            HStack {
                if studio.mode != .local {
                    Button("Open on This Mac…") {
                        requestLocalAfterSheet = true
                        showingConnections = false
                    }
                    .help("Open this Mac’s separate Studio")
                }
                Spacer()
                Button("Cancel", role: .cancel) { showingConnections = false }
                if connectionMethod != .nearby {
                    Button("Connect") {
                        guard let remote = enteredRemote else { return }
                        showingConnections = false
                        Task {
                            if isCurrent(remote) && studio.canRefresh {
                                rememberAfterReconnect = studio.connectionID
                                await studio.refresh(force: true)
                                if studio.online, isCurrent(remote) {
                                    rememberChoice(.connected, remote: remote)
                                    rememberAfterReconnect = nil
                                }
                            } else {
                                await open(.connected, remote: remote)
                            }
                        }
                    }
                    .disabled(enteredRemote == nil)
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                }
            }
        }
        .padding(24)
        .frame(width: 470)
    }

    private var enteredRemote: StudioRemoteConnection? {
        if connectionMethod == .ssh {
            let target = sshTarget.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !target.isEmpty else { return nil }
            return .ssh(StudioSSHProfile(target: target, sshPort: sshPort, servicePort: servicePort,
                                         identityFile: sshIdentity, knownHostsFile: sshHostKeys))
        }
        return connectionMethod == .address ? (try? StudioAPI.loopbackAddress(address)).map(StudioRemoteConnection.address) : nil
    }

    private func isCurrent(_ remote: StudioRemoteConnection) -> Bool {
        switch (remote, currentRemote) {
        case (.nearby(let proposed), .nearby(let active)): proposed.deviceID == active.deviceID && proposed.pin == active.pin
        case (.ssh(let proposed), .ssh(let active)): proposed == active
        case (.address(let proposed), .address(let active)): proposed == active
        default: false
        }
    }

    private func open(_ mode: StudioMode, remote: StudioRemoteConnection? = nil, remember: Bool = true,
                      acceptReplacement: Bool = false) async {
        switch remote {
        case .nearby(let grant):
            await studio.open(mode, nearby: grant)
            studio.noteDiscoveredStudio(nearbyDiscovery.endpoints)
        case .ssh(let profile):
            await studio.open(mode, ssh: profile, acceptReplacement: acceptReplacement)
        case .address(let url):
            await studio.open(mode, address: url.absoluteString, acceptReplacement: acceptReplacement)
        case nil:
            await studio.open(mode)
        }
        guard remember, studio.mode == mode else { return }
        if let remote {
            guard isCurrent(remote) else { return }
            if !studio.online { rememberAfterReconnect = studio.connectionID }
        }
        guard studio.hasStudio, !studio.changedStudio else { return }
        rememberChoice(mode, remote: remote)
    }

    private func rememberChoice(_ mode: StudioMode, remote: StudioRemoteConnection?) {
        switch remote {
        case .nearby(let grant):
            do {
                if savedNearby != grant { try StudioNearbyCredentials.save(grant) }
                savedNearby = grant
                lastRemoteMethod = "nearby"
                nearbySetupIssue = nil
            } catch {
                nearbySetupIssue = error.localizedDescription
                return
            }
        case .ssh(let profile):
            guard let encoded = try? JSONEncoder().encode(profile) else { return }
            lastSSH = encoded
            lastRemoteMethod = "ssh"
        case .address(let url):
            lastAddress = url.absoluteString
            lastRemoteMethod = "address"
        case nil:
            guard mode == .local else { return }
            StudioConnectionStartup.rememberLocal()
            return
        }
        UserDefaults.standard.set(mode.rawValue, forKey: StudioConnectionStartup.modeKey)
    }

    private func loadConnectionSettings() {
        address = lastAddress
        connectionMethod = .nearby
        nearbyDiscovery.start()
        let selected = currentRemote ?? rememberedRemote
        let profile: StudioSSHProfile?
        if case .ssh(let active) = selected { profile = active } else { profile = savedSSH }
        if let profile {
            sshTarget = profile.target
            sshPort = profile.sshPort
            servicePort = profile.servicePort
            sshIdentity = profile.identityFile
            sshHostKeys = profile.knownHostsFile
        }
        if case .address(let url) = selected { address = url.absoluteString }
    }

    private func connectNearby(_ grant: StudioNearbyGrant) async throws {
        try StudioNearbyCredentials.save(grant)
        savedNearby = grant
        rememberChoice(.connected, remote: .nearby(grant))
        await open(.connected, remote: .nearby(grant), remember: false)
        guard studio.online, studio.studioID == grant.endpoint.studioID else {
            throw StudioAPIError.http(0, studio.problem ?? "The Mac could not open the paired Studio.")
        }
        showingConnections = false
    }

    private func selectSSHFile(for selection: Binding<String>) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.showsHiddenFiles = true
        if panel.runModal() == .OK, let url = panel.url {
            selection.wrappedValue = url.path(percentEncoded: false)
        }
    }

    private func argument(_ key: String, in arguments: [String]) -> String? {
        guard let index = arguments.firstIndex(of: key), arguments.indices.contains(index + 1) else { return nil }
        return arguments[index + 1]
    }
}

private struct StudioConflictView: View {
    @Environment(\.dismiss) private var dismiss
    var studio: StudioWorkspace
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Review Pending Edit").font(.title2.bold())
            if let conflict = studio.conflict {
                Text(studio.message ?? "This item was changed on another device.").foregroundStyle(.secondary)
                if let remote = studio.currentRecord(for: conflict), let fields = conflict.body {
                    Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 8) {
                        GridRow { Text("Field"); Text("On Host"); Text("Your Edit") }.font(.headline)
                        ForEach(fields.keys.sorted().filter {
                            (fields[$0]?.string != nil || fields[$0]?.number != nil) && fields[$0] != remote.fields[$0]
                        }, id: \.self) { key in
                            GridRow {
                                Text(key.replacingOccurrences(of: "_", with: " ").capitalized)
                                Text(display(remote.fields[key])).foregroundStyle(.secondary)
                                Text(display(fields[key]))
                            }
                        }
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
                HStack {
                    Button("Keep Pending", role: .cancel) { dismiss() }
                    Spacer()
                    Button("Discard Edit", role: .destructive) {
                        Task {
                            do { try await studio.discardConflict(); dismiss() }
                            catch { self.error = error.localizedDescription }
                        }
                    }
                    if let fields = conflict.body, studio.currentRecord(for: conflict) != nil {
                        Button("Use My Version") {
                            Task {
                                do { try await studio.retryConflict(using: fields); dismiss() }
                                catch { self.error = error.localizedDescription }
                            }
                        }
                    }
                }
            }
        }
        .padding(24)
        .frame(minWidth: 480)
    }

    private func display(_ value: StudioValue?) -> String {
        value?.string ?? value?.number.map { $0.formatted() } ?? "—"
    }
}
