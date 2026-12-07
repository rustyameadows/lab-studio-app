import SwiftUI
import UIKit

struct PhonePrintQueue: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var printer: Int?
    @State private var loaded: LoadedQueue?
    @State private var issue: String?
    @State private var loading = false
    @State private var requestID = UUID()

    private struct Scope: Equatable {
        let connection: UUID
        let printer: Int?
    }

    private struct LoadedQueue {
        let scope: Scope
        var page: StudioPrintQueue
    }

    private var scope: Scope { Scope(connection: studio.connectionID, printer: printer) }
    private var page: StudioPrintQueue? { loaded?.scope == scope ? loaded?.page : nil }

    var body: some View {
        List {
            if let printers = loaded?.scope.connection == scope.connection ? loaded?.page.printers : nil, !printers.isEmpty {
                Picker("Printer", selection: $printer) {
                    Text("All printers").tag(Int?.none)
                    ForEach(printers) { printer in Text(printer.name).tag(Optional(printer.id)) }
                }
            }
            if !studio.online {
                Label(page == nil ? "Connect to Studio to see the print queue." : "Showing the last loaded print queue.",
                      systemImage: "wifi.slash")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if let issue { PhoneProblem(message: issue) }
            if let page {
                jobs("Current prints", page.current, empty: "No printers are running a job.")
                jobs("Waiting", page.queue, empty: "No plates are waiting to print.")
                jobs("History", page.history, empty: "Completed and recorded prints will appear here.")
                if let cursor = page.before, studio.online {
                    Button("Load older prints") { Task { await load(before: cursor) } }
                        .disabled(loading)
                }
            } else if loading {
                ProgressView("Loading print queue…")
            }
        }
        .navigationTitle("Print Queue")
        .refreshable { await load() }
        .task(id: FeedRequest(scope: scope, online: studio.online)) { await load() }
    }

    private struct FeedRequest: Equatable {
        let scope: Scope
        let online: Bool
    }

    private func jobs(_ title: String, _ items: [StudioPrintQueue.Job], empty: String) -> some View {
        Section(title) {
            if items.isEmpty {
                Text(empty).foregroundStyle(.secondary)
            }
            ForEach(items) { job in
                NavigationLink {
                    PhonePrintJobDetail(job: job, connection: scope.connection)
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(job.name).font(.headline)
                        Text("\(job.printerName) · \(job.phaseTitle)")
                            .foregroundStyle(.secondary).font(.subheadline)
                        if let progress = job.progressFraction {
                            ProgressView(value: progress) { Text(progress, format: .percent.precision(.fractionLength(0))) }
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
        }
    }

    private func load(before: String? = nil) async {
        guard studio.online else { return }
        let source = scope
        let request = UUID()
        requestID = request
        loading = true
        issue = nil
        defer { if requestID == request { loading = false } }
        do {
            let response = try await studio.printQueue(printer: source.printer, before: before, connection: source.connection)
            guard scope == source, requestID == request, !Task.isCancelled else { return }
            if before != nil, var loaded, loaded.scope == source, loaded.page.before == before {
                let visible = Set(loaded.page.history.map(\.id))
                loaded.page.history.append(contentsOf: response.history.filter { !visible.contains($0.id) })
                loaded.page.before = response.before
                self.loaded = loaded
            } else if before == nil {
                loaded = LoadedQueue(scope: source, page: response)
            }
        } catch where !Task.isCancelled && scope == source && requestID == request {
            if (error as? StudioAPIError)?.status == 404 {
                if source.printer != nil {
                    printer = nil
                } else {
                    issue = "Print Queue requires an updated Studio host."
                }
            } else {
                issue = error.localizedDescription
            }
        } catch {}
    }
}

private struct PhonePrintJobDetail: View {
    @Environment(PhoneStudio.self) private var studio
    let job: StudioPrintQueue.Job
    let connection: UUID
    @State private var image: UIImage?
    @State private var exported: URL?
    @State private var issue: String?
    @State private var exporting = false

    var body: some View {
        List {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .accessibilityLabel("Print preview")
            }
            Section {
                LabeledContent("Status", value: job.phaseTitle)
                LabeledContent("Printer", value: job.printerName)
                if let filament = job.filament { LabeledContent("Filament", value: filament) }
                if let printedOn = job.printedOn {
                    LabeledContent("Print date", value: printedOn)
                } else if let endedOn = job.endedOn {
                    LabeledContent("Ended") { Text(endedOn, format: .dateTime.month().day().year().hour().minute()) }
                }
                if let progress = job.progressFraction {
                    LabeledContent("Progress") { Text(progress, format: .percent.precision(.fractionLength(0))) }
                }
            }
            if let plate = job.plateResource {
                Button("Share print file", systemImage: "square.and.arrow.up") {
                    exporting = true
                    Task {
                        defer { exporting = false }
                        guard studio.connectionID == connection else { return }
                        do { exported = try await studio.download(plate, fallback: "Lab-\(job.id).gcode.3mf") }
                        catch { issue = error.localizedDescription }
                    }
                }
                .disabled(exporting || !studio.online)
            }
            if let issue { PhoneProblem(message: issue) }
        }
        .navigationTitle(job.name)
        .modifier(PhoneShare(url: $exported))
        .task(id: studio.online) {
            guard image == nil, let resource = job.previewResource else { return }
            if let data = try? await studio.printQueueImage(resource, connection: connection) { image = UIImage(data: data) }
        }
    }
}
