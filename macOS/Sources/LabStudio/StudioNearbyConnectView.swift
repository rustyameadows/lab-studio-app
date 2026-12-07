import SwiftUI

struct StudioNearbyConnectView: View {
    let discovery: StudioNearbyDiscovery
    let connect: (StudioNearbyGrant) async throws -> Void

    @State private var selected: StudioNearbyEndpoint?
    @State private var attempt: StudioNearbyAttempt?
    @State private var busy = false
    @State private var issue: String?
    @State private var work: Task<Void, Never>?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let attempt {
                Text(selected?.name ?? "Nearby Studio").font(.headline)
                Text("Check that this code matches the one on Linux. Choose Codes Match on both computers.")
                    .foregroundStyle(.secondary)
                Text(attempt.code)
                    .font(.system(size: 42, weight: .semibold, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 9)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                HStack {
                    Button("Back", action: cancel)
                    Spacer()
                    if busy { ProgressView().controlSize(.small).accessibilityLabel("Waiting for Linux approval") }
                    Button("Codes Match") { confirm(attempt) }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy)
                }
            } else {
                Text("On Linux, open Share Studio and choose Pair a device.").foregroundStyle(.secondary)
                if discovery.endpoints.isEmpty {
                    Label(discovery.status ?? "Looking for nearby studios…", systemImage: "wifi")
                        .foregroundStyle(.secondary)
                } else {
                    ScrollView {
                        VStack(spacing: 4) {
                            ForEach(discovery.endpoints, id: \.origin) { endpoint in
                                Button { begin(endpoint) } label: {
                                    HStack(spacing: 12) {
                                        Image(systemName: "desktopcomputer").foregroundStyle(.secondary)
                                        Text(endpoint.name).lineLimit(2).multilineTextAlignment(.leading)
                                        Spacer(minLength: 8)
                                        Text("Pair").font(.callout.weight(.semibold)).foregroundStyle(Color.accentColor)
                                    }
                                    .padding(10)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .help("Pair with \(endpoint.name)")
                            }
                        }
                    }
                    .frame(maxHeight: 182)
                    .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 10))
                }
                if busy { ProgressView("Contacting Studio…").controlSize(.small) }
            }
            if let issue {
                Label(issue, systemImage: "exclamationmark.circle")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
        .disabled(attempt == nil && busy)
        .onDisappear { cancel() }
    }

    private func begin(_ endpoint: StudioNearbyEndpoint) {
        work?.cancel()
        selected = endpoint
        issue = nil
        busy = true
        work = Task {
            do {
                let name = Host.current().localizedName ?? "Mac"
                let opened = try await StudioNearbyAttempt.open(endpoint, deviceName: name)
                guard !Task.isCancelled else { return }
                attempt = opened
            } catch where !Task.isCancelled { issue = error.localizedDescription }
            catch {}
            if !Task.isCancelled { busy = false }
        }
    }

    private func confirm(_ attempt: StudioNearbyAttempt) {
        issue = nil
        busy = true
        work = Task {
            do {
                let grant = try await attempt.confirm()
                try Task.checkCancellation()
                try await connect(grant)
            } catch where !Task.isCancelled {
                issue = error.localizedDescription
            } catch {}
            if !Task.isCancelled { busy = false }
        }
    }

    private func cancel() {
        work?.cancel()
        work = nil
        attempt = nil
        selected = nil
        issue = nil
        busy = false
    }
}
