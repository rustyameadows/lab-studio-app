import AppKit
import SwiftUI

struct StudioSurfacesView: View {
    var studio: StudioWorkspace
    @State private var selection: String?
    @State private var draft: StudioFields = [:]
    @State private var preview: SurfacePreview?
    @State private var previewIssue: String?
    @State private var finishColor = "#b2916a"
    @State private var showingPlate = false
    @State private var issue: String?
    @State private var message: String?
    @State private var busy = false

    private let patterns = ["smooth", "bumps", "stipple", "ribs", "knurl"]
    private let newProfile: StudioFields = [
        "name": .string("New Surface"), "kind": .string("bumps"), "height": .double(0.32),
        "pitch": .double(1.8), "angle": .int(0), "seed": .int(17),
        "description": .string(""), "notes": .string(""), "layer": .double(0.16),
        "nozzle": .double(0.4), "wall": .double(1.2)
    ]
    private var profiles: [StudioRecord] { studio.records("surface-profiles") }
    private var spools: [StudioRecord] { studio.records("filaments") }
    private var previewRequest: DraftRequest {
        DraftRequest(surface: selection, fields: draft, online: studio.online)
    }

    var body: some View {
        HSplitView {
            VStack(alignment: .leading, spacing: 5) {
                Button("New Surface", systemImage: "plus") {
                    selection = nil
                    draft = newProfile
                    issue = nil
                    message = nil
                }
                .padding([.top, .horizontal], 12)
                .disabled(!studio.online)
                List(profiles, selection: $selection) { profile in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(profile.title)
                        Text(profile.text("kind").capitalized + " · Revision " + String(profile.fields["revision"]?.int ?? 1))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .tag(profile.id)
                }
            }
            .frame(minWidth: 205, idealWidth: 250, maxWidth: 320)
            ScrollView {
                if draft.isEmpty {
                    ContentUnavailableView("Surface Library", systemImage: "square.3.layers.3d",
                                           description: Text("Select a saved finish or create a dimensioned surface."))
                        .frame(minHeight: 540)
                } else {
                    VStack(alignment: .leading, spacing: 16) {
                        HStack {
                            Text(draft["name"]?.string ?? "Surface").font(.largeTitle.weight(.semibold))
                            Spacer()
                            if draft["revision"] != nil {
                                Button("Prepare Plate…", systemImage: "square.stack.3d.up") { showingPlate = true }
                                    .disabled(!studio.online || spools.isEmpty)
                            }
                            Button("Save Finish") { Task { await save() } }
                                .buttonStyle(.borderedProminent)
                                .disabled(!studio.online || busy)
                        }
                        Group {
                            if let preview, preview.request.surface == selection {
                                StudioSTLPreview(data: preview.data, colorHex: finishColor)
                                    .overlay(alignment: .topTrailing) {
                                        if studio.online && preview.request != previewRequest && previewIssue == nil {
                                            ProgressView().controlSize(.small).padding(12)
                                                .accessibilityLabel("Updating surface preview")
                                        }
                                    }
                            } else if studio.online && previewIssue == nil {
                                ProgressView().controlSize(.small)
                            } else {
                                ContentUnavailableView("Surface Preview", systemImage: "cube",
                                                       description: Text(previewIssue ?? "Reconnect to generate this surface."))
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 300)
                        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
                        Form {
                            TextField("Name", text: text("name"))
                            Picker("Pattern", selection: text("kind")) {
                                ForEach(patterns, id: \.self) { Text($0.capitalized).tag($0) }
                            }
                            if draft["kind"]?.string != "smooth" {
                                dimension("Relief", field: "height", unit: "mm")
                                dimension("Pitch", field: "pitch", unit: "mm")
                                dimension("Angle", field: "angle", unit: "°")
                                TextField("Seed", value: integer("seed"), format: .number)
                            }
                            dimension("Suggested layer height", field: "layer", unit: "mm")
                            dimension("Suggested nozzle", field: "nozzle", unit: "mm")
                            dimension("Suggested wall", field: "wall", unit: "mm")
                            TextField("Description", text: text("description"))
                            TextField("Notes", text: text("notes"), axis: .vertical)
                        }
                        if let message { Text(message).foregroundStyle(.secondary) }
                        if let issue = issue ?? previewIssue { Text(issue).foregroundStyle(.orange) }
                    }
                    .padding(25)
                }
            }
            .frame(minWidth: 420)
        }
        .onChange(of: profiles, initial: true) { _, values in
            if selection == nil && draft.isEmpty { selection = values.first?.id }
        }
        .onChange(of: selection) { _, id in
            if let row = profiles.first(where: { $0.id == id }) {
                draft = row.fields
                issue = nil
                message = nil
            }
        }
        .task(id: previewRequest) { [request = previewRequest] in
            previewIssue = nil
            guard request.online, !request.fields.isEmpty, let api = studio.api else { return }
            do {
                try await Task.sleep(for: .milliseconds(210))
                let result = try await api.transfer("surfaces/preview", method: "POST",
                                                    body: JSONEncoder().encode(request.fields))
                if !Task.isCancelled { preview = SurfacePreview(request: request, data: result.data) }
            } catch where !Task.isCancelled { previewIssue = error.localizedDescription }
            catch {}
        }
        .sheet(isPresented: $showingPlate) {
            StudioSurfacePlate(studio: studio, profile: StudioRecord(draft))
        }
    }

    private struct DraftRequest: Equatable {
        let surface: String?
        let fields: StudioFields
        let online: Bool
    }

    private struct SurfacePreview {
        let request: DraftRequest
        let data: Data
    }

    private func text(_ key: String) -> Binding<String> {
        Binding(get: { draft[key]?.string ?? "" }, set: { draft[key] = .string($0) })
    }

    private func integer(_ key: String) -> Binding<Int> {
        Binding(get: { draft[key]?.int ?? 0 }, set: { draft[key] = .int($0) })
    }

    private func dimension(_ title: String, field: String, unit: String) -> some View {
        HStack {
            TextField(title, value: Binding(
                get: { draft[field]?.number ?? 0 },
                set: { draft[field] = .double($0) }
            ), format: .number.precision(.fractionLength(0...3)))
            Text(unit).foregroundStyle(.secondary)
        }
    }

    private func save() async {
        guard let api = studio.api else { return }
        let id = draft["id"]?.int
        busy = true
        defer { busy = false }
        do {
            let path = id.map { "surfaces/profiles/" + String($0) } ?? "surfaces/profiles"
            let saved: StudioRecord = try await api.write(path, method: id == nil ? "POST" : "PUT", body: draft)
            await studio.refresh(force: true)
            selection = saved.id
            draft = saved.fields
            message = "Saved revision " + String(saved.fields["revision"]?.int ?? 1)
            issue = nil
        } catch { issue = error.localizedDescription }
    }
}

private struct StudioSurfacePlate: View {
    @Environment(\.dismiss) private var dismiss
    var studio: StudioWorkspace
    let profile: StudioRecord
    @State private var filament: Int?
    @State private var busy = false
    @State private var issue: String?
    @State private var comparison = "single"

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text("Prepare Surface Plate").font(.title2.bold())
            Text(profile.title).foregroundStyle(.secondary)
            Picker("Filament", selection: $filament) {
                ForEach(studio.records("filaments").filter { $0.recordID != nil }) { spool in
                    Text(spool.title).tag(spool.recordID)
                }
            }
            if profile.text("kind") != "smooth" {
                Picker("Layout", selection: $comparison) {
                    Text("Single finish").tag("single")
                    Text("Compare relief").tag("relief")
                }
            }
            if let issue { Text(issue).foregroundStyle(.orange) }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                Button("Save 3MF…") { Task { await save() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy || filament == nil)
            }
        }
        .padding(24)
        .frame(width: 435)
        .onAppear { filament = studio.records("filaments").first(where: { $0.recordID != nil })?.recordID }
    }

    private func save() async {
        guard let api = studio.api, let filament, let id = profile.recordID,
              let revision = profile.fields["revision"]?.int else { return }
        busy = true
        defer { busy = false }
        do {
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "surface-plate.3mf"
            panel.canCreateDirectories = true
            guard panel.runModal() == .OK, let destination = panel.url else { return }
            let request: StudioFields = ["id": .int(id), "revision": .int(revision),
                                         "mode": .string(comparison), "filaments": .array([.int(filament)])]
            let reply = try await api.transfer("surfaces/plate", method: "POST", body: JSONEncoder().encode(request))
            try reply.data.write(to: destination, options: .atomic)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}
