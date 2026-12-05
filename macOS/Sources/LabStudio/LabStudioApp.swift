import AppKit
import SwiftUI

enum StudioPage: String, Identifiable, CaseIterable {
    case library, catalog, parts, palettes, surfaces, bench, devices, preferences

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
    @State private var menuMonitor = StudioMenuMonitor()
    @State private var page: StudioPage? = .library
    @AppStorage(StudioMenuPreference.key) private var showPrinterMenu = true
    @AppStorage("useNativeWorkspaces") private var nativeWorkspaces = false

    var body: some Scene {
        Window("Lab Studio", id: "studio") {
            StudioWindow(studio: studio, menuMonitor: menuMonitor, page: $page, nativeWorkspaces: $nativeWorkspaces)
                .frame(minWidth: 500, minHeight: 585)
        }
        .defaultSize(width: 1280, height: 800)
        .commands {
            CommandMenu("Studio") {
                ForEach(Array(StudioPage.allCases.enumerated()), id: \.element.id) { index, destination in
                    Button(destination.title) { page = destination }
                        .keyboardShortcut(KeyEquivalent(Character(String(index + 1))), modifiers: [.command])
                }
                Divider()
                Toggle("Native workspaces", isOn: $nativeWorkspaces)
                Button("Switch studio…") { studio.stop() }
                Button("Back up studio…") { Task { await StudioArchive.export(from: studio) } }
                    .disabled(!studio.online || studio.demo)
                Button("Import studio backup…") { Task { await StudioArchive.importBackup(into: studio) } }
                Button("Open default local studio") {
                    UserDefaults.standard.removeObject(forKey: StudioArchive.localDatabasePreference)
                    Task { await studio.open(.local) }
                }
                Button("Refresh Studio") { Task { await studio.refresh(force: true) } }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(!studio.canRefresh)
            }
        }

        Settings {
            Form {
                Toggle("Show printers in the menu bar", isOn: $showPrinterMenu)
            }
            .formStyle(.grouped)
            .frame(width: 400, height: 140)
            .onChange(of: showPrinterMenu) {
                if showPrinterMenu { Task { await menuMonitor.refreshRows(studio) } }
            }
        }

        MenuBarExtra("Lab Studio", systemImage: "printer", isInserted: $showPrinterMenu) {
            StudioMenu(studio: studio, monitor: menuMonitor, page: $page)
        }
    }
}

private struct StudioWindow: View {
    var studio: StudioWorkspace
    var menuMonitor: StudioMenuMonitor
    @Binding var page: StudioPage?
    @Binding var nativeWorkspaces: Bool
    @State private var address = "http://127.0.0.1:8765"
    @State private var connecting = false
    @State private var useSSH = false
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
    @AppStorage("lastLabStudioMode") private var lastMode = ""
    @AppStorage("lastLabStudioAddress") private var lastAddress = "http://127.0.0.1:8765"
    @AppStorage("lastLabStudioSSH") private var lastSSH = Data()

    var body: some View {
        Group {
            if studio.hasStudio {
                openedStudio
            } else {
                welcome
            }
        }
        .sheet(isPresented: $connecting) { connectSheet }
        .sheet(isPresented: $showConflict) {
            StudioConflictView(studio: studio)
        }
        .onChange(of: studio.connectionID) {
            if webConnection != studio.connectionID { webOrigin = nil }
            workOffline = false
        }
        .onChange(of: studio.online, initial: true) { rememberWebConnection() }
        .onChange(of: studio.api?.origin) { rememberWebConnection() }
        .onChange(of: page) {
            if page != .devices { studio.printerNavigation = nil }
        }
        .task {
            menuMonitor.start(studio: studio) {
                let arguments = ProcessInfo.processInfo.arguments
                if arguments.contains("--demo") { await open(.demo) }
                else if let target = argument("--ssh-target", in: arguments) {
                    useSSH = true
                    sshTarget = target
                    sshIdentity = argument("--ssh-identity", in: arguments) ?? ""
                    sshHostKeys = argument("--ssh-known-hosts", in: arguments) ?? ""
                    sshPort = argument("--ssh-port", in: arguments).flatMap(Int.init) ?? 22
                    servicePort = argument("--studio-port", in: arguments).flatMap(Int.init) ?? 8765
                    await open(.connected, remember: arguments.contains("--remember"))
                } else if let index = arguments.firstIndex(of: "--connect"),
                        arguments.indices.contains(index + 1) {
                    address = arguments[index + 1]
                    await open(.connected, remember: false)
                } else if let mode = StudioMode(rawValue: lastMode) {
                    loadConnectionSettings()
                    await open(mode)
                }
            }
            if studio.mode != nil {
                await studio.refresh()
                await menuMonitor.refreshRows(studio)
            }
        }
    }

    private var openedStudio: some View {
        let current = page ?? .library
        let requestedPrinter = current == .devices ? studio.printerNavigation : nil
        let origin = if studio.online { studio.api?.origin } else if webConnection == studio.connectionID { webOrigin } else { nil as URL? }
        let showNative = nativeWorkspaces || workOffline || origin == nil
        return ZStack(alignment: .top) {
            if let origin {
                StudioWebWorkspace(origin: origin, route: requestedPrinter?.route ?? current.webRoute, demo: studio.demo,
                                   online: studio.online, active: !showNative, studioID: studio.studioID,
                                   navigationRequestID: requestedPrinter?.requestID) { route in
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
            } else if !studio.online {
                connectionBanner
            }
        }
        .navigationTitle("Lab Studio")
    }

    private func rememberWebConnection() {
        guard studio.online, let origin = studio.api?.origin else { return }
        webOrigin = origin
        webConnection = studio.connectionID
    }

    private var connectionBanner: some View {
        HStack(alignment: .center, spacing: 14) {
            VStack(alignment: .leading, spacing: 3) {
                Text("Host disconnected").font(.subheadline.weight(.semibold))
                Text(studio.changedStudio ? (studio.problem ?? "This address now opens a different studio.")
                     : "Reconnect to continue. Your place in the studio is kept here.")
                    .font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            if studio.hasOfflineCopy {
                Button("Work offline") {
                    lastWebPage = page ?? .library
                    workOffline = true
                }
            }
            Button("Reconnect") { Task { await studio.refresh(force: true) } }
        }
        .padding(12)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
        .padding(12)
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
                    ForEach([StudioPage.library, .surfaces, .parts, .palettes, .bench, .devices, .preferences]) { destination in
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
                Button {
                    if !useSSH { address = studio.selectedAddress }
                    connecting = true
                } label: {
                    Label("Connections", systemImage: "link")
                        .font(.custom("Helvetica Neue", size: 14).weight(.medium))
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                }.buttonStyle(.plain)
                Rectangle().fill(.black).frame(height: 1).padding(.top, 12)
                HStack(spacing: 8) {
                    Circle().strokeBorder(.black, lineWidth: 1)
                        .background(studio.online ? .black : .clear, in: Circle())
                        .frame(width: 7, height: 7)
                    Text(studio.online ? "Host connected" : "Host disconnected")
                    Spacer(minLength: 0)
                    if !studio.pending.isEmpty { Text("\(studio.pending.count) pending") }
                }
                .font(.custom("Helvetica Neue", size: 12))
                .padding([.top, .horizontal], 9)
                if let problem = studio.problem {
                    Text(problem).font(.caption).foregroundStyle(.orange).lineLimit(3).padding(.top, 6)
                }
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
            NativeStudioPage(page: current, studio: studio, openCatalog: { page = .catalog })
                .id(current)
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
                HStack(spacing: 10) { ProgressView().controlSize(.small); Text("Opening studio…") }
            } else {
                HStack(spacing: 9) {
                    Button("Use This Mac") { Task { await open(.local) } }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.defaultAction)
                    Button("Connect to a Studio…") {
                        if sshTarget.isEmpty { loadConnectionSettings() }
                        connecting = true
                    }
                    Button("Try the Demo") { Task { await open(.demo) } }
                }
                .controlSize(.large)
            }
            if let problem = studio.problem {
                Label(problem, systemImage: "exclamationmark.circle")
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: 650, alignment: .leading)
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var connectSheet: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Connect to a Studio").font(.title2.bold())
            Picker("Connection", selection: $useSSH) {
                Text("SSH").tag(true)
                Text("Local Address").tag(false)
            }.pickerStyle(.segmented)
            if useSSH {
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
                Text("Connect to a studio or an existing SSH tunnel on this Mac.")
                    .foregroundStyle(.secondary)
                TextField("Studio address", text: $address, prompt: Text("http://127.0.0.1:8765"))
                    .textFieldStyle(.roundedBorder)
            }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { connecting = false }
                Button("Connect") {
                    connecting = false
                    Task { await open(.connected, acceptReplacement: true) }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(24)
        .frame(width: 450)
    }

    private func open(_ mode: StudioMode, remember: Bool = true, acceptReplacement: Bool = false) async {
        let profile: StudioSSHProfile? = mode == .connected && useSSH ? StudioSSHProfile(
            target: sshTarget.trimmingCharacters(in: .whitespacesAndNewlines), sshPort: sshPort,
            servicePort: servicePort, identityFile: sshIdentity, knownHostsFile: sshHostKeys
        ) : nil
        await studio.open(mode, address: address, ssh: profile, acceptReplacement: acceptReplacement)
        if remember && studio.hasStudio && mode != .demo {
            lastMode = mode.rawValue
            if mode == .connected {
                lastAddress = address
                lastSSH = profile.flatMap { try? JSONEncoder().encode($0) } ?? Data()
            }
        }
    }

    private func loadConnectionSettings() {
        address = lastAddress
        if let profile = try? JSONDecoder().decode(StudioSSHProfile.self, from: lastSSH) {
            useSSH = true
            sshTarget = profile.target
            sshPort = profile.sshPort
            servicePort = profile.servicePort
            sshIdentity = profile.identityFile
            sshHostKeys = profile.knownHostsFile
        }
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
