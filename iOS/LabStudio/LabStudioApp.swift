import SwiftUI
import UIKit

@main
struct LabStudioApp: App {
    var body: some Scene {
        WindowGroup {
            StudioScreen()
                .preferredColorScheme(.light)
        }
    }
}

@Observable
final class StudioConnection {
    struct Session: Identifiable {
        let id = UUID()
        let endpoint: StudioEndpoint
        let identity: StudioIdentity
    }

    enum State: Equatable {
        case disconnected
        case online
        case interrupted(String)
        case moved
    }

    private(set) var session: Session?
    private(set) var state = State.disconnected
    private(set) var connecting = false
    private(set) var reconnectToken = UUID()
    private var revision = UUID()
    private var checking = false

    var online: Bool { state == .online }

    @discardableResult
    func connect(address: String) async throws -> StudioEndpoint {
        guard !connecting else { throw CancellationError() }
        connecting = true
        let revision = UUID()
        self.revision = revision
        defer { connecting = false }

        let endpoint = try StudioEndpoint(address)
        let identity = try await endpoint.probe()
        try Task.checkCancellation()

        if let session, session.endpoint == endpoint, session.identity == identity {
            reconnectToken = UUID()
        } else {
            session = Session(endpoint: endpoint, identity: identity)
        }
        state = .online
        return endpoint
    }

    func refresh() async {
        guard let session, state != .moved, !connecting, !checking else { return }
        let expected = revision
        checking = true
        defer { checking = false }
        do {
            let identity = try await session.endpoint.probe()
            guard !Task.isCancelled, expected == revision else { return }
            guard identity == session.identity else {
                state = .moved
                return
            }
            if state != .online { reconnectToken = UUID() }
            state = .online
        } catch {
            guard !Task.isCancelled, expected == revision else { return }
            if let issue = error as? StudioConnectionIssue, case .demoRequired = issue {
                state = .moved
            } else {
                state = .interrupted(error.localizedDescription)
            }
        }
    }

    func pageFailed(_ error: any Error, for sessionID: UUID) {
        guard session?.id == sessionID, state != .moved else { return }
        state = .interrupted(error.localizedDescription)
    }
}

private struct StudioScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("studioAddress") private var savedAddress = ""
    @State private var studio = StudioConnection()
    @State private var restored = false
    @State private var showConnections = false
    @State private var restoreError: String?
    @State private var exported: StudioExport?
    @State private var exportError: String?

    var body: some View {
        Group {
            if let session = studio.session {
                StudioWebView(session: session, online: studio.online, reconnectToken: studio.reconnectToken,
                              onPageFailure: { studio.pageFailed($0, for: session.id) },
                              onDownload: { exported = $0 },
                              onDownloadFailure: { exportError = $0.localizedDescription })
                    .id(session.id)
                    .safeAreaInset(edge: .bottom, spacing: 0) { connectionBar }
            } else {
                addressForm(canCancel: false)
            }
        }
        .background(.white)
        .sheet(isPresented: $showConnections) {
            addressForm(canCancel: true)
        }
        .sheet(item: $exported) { export in
            StudioShareSheet(export: export)
        }
        .alert("Download unavailable", isPresented: Binding(
            get: { exportError != nil }, set: { if !$0 { exportError = nil } }
        )) {
            Button("OK") { exportError = nil }
        } message: {
            Text(exportError ?? "")
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            if !restored {
                if !savedAddress.isEmpty {
                    do { try await studio.connect(address: savedAddress) }
                    catch where !Task.isCancelled { restoreError = error.localizedDescription }
                    catch {}
                }
                if !Task.isCancelled { restored = true }
            }
            while !Task.isCancelled {
                await studio.refresh()
                do { try await Task.sleep(for: .seconds(6)) }
                catch { return }
            }
        }
    }

    private var connectionBar: some View {
        HStack {
            switch studio.state {
            case .online:
                EmptyView()
            case .moved:
                Label("Studio changed", systemImage: "exclamationmark.circle")
            case .interrupted(let reason):
                Label("Host disconnected", systemImage: "exclamationmark.circle")
                    .accessibilityHint(reason)
            case .disconnected:
                Label("Host disconnected", systemImage: "exclamationmark.circle")
            }
            Spacer()
            if case .interrupted = studio.state {
                Button("Reconnect") { Task { await studio.refresh() } }
            }
            Button {
                restoreError = nil
                showConnections = true
            } label: {
                Label("Change studio", systemImage: "link")
                    .labelStyle(.iconOnly)
                    .frame(minWidth: 44, minHeight: 44)
            }
            .accessibilityLabel("Change studio")
        }
        .font(.footnote)
        .tint(.black)
        .frame(minHeight: 44)
        .padding(.leading, 16)
        .padding(.trailing, 6)
        .background(.white)
        .overlay(alignment: .top) { Divider() }
    }

    private func addressForm(canCancel: Bool) -> some View {
        StudioAddressForm(studio: studio, savedAddress: savedAddress, previousError: restoreError,
                          cancellation: canCancel ? { showConnections = false } : nil) { endpoint in
            savedAddress = endpoint.origin.absoluteString
            restoreError = nil
            showConnections = false
        }
    }
}

private struct StudioAddressForm: View {
    let studio: StudioConnection
    let savedAddress: String
    let previousError: String?
    let cancellation: (() -> Void)?
    let connected: (StudioEndpoint) -> Void

    @State private var address = ""
    @State private var error: String?
    @FocusState private var editingAddress: Bool

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Studio address", text: $address, prompt: Text("http://Mac-address:18777"))
                        .keyboardType(.URL)
                        .textContentType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .submitLabel(.go)
                        .focused($editingAddress)
                        .onSubmit(connect)
                    Button(action: connect) {
                        if studio.connecting { ProgressView("Connecting…") }
                        else { Text("Connect") }
                    }
                    .disabled(studio.connecting || address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } footer: {
                    Text("Enter the address of a Lab Studio host. A local HTTP address can open the demo.")
                }
                if let error = error ?? previousError {
                    Section {
                        Label(error, systemImage: "exclamationmark.circle")
                    }
                }
            }
            .navigationTitle("Connect to a studio")
            .navigationBarTitleDisplayMode(.inline)
            .tint(.black)
            .toolbar {
                if let cancellation {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", action: cancellation).disabled(studio.connecting)
                    }
                }
            }
            .onAppear {
                guard address.isEmpty else { return }
                address = savedAddress
                #if targetEnvironment(simulator)
                if address.isEmpty { address = "http://127.0.0.1:18777" }
                #endif
            }
        }
        .interactiveDismissDisabled(studio.connecting)
    }

    private func connect() {
        guard !studio.connecting, !address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        editingAddress = false
        error = nil
        Task {
            do { connected(try await studio.connect(address: address)) }
            catch is CancellationError {}
            catch { self.error = error.localizedDescription }
        }
    }
}
