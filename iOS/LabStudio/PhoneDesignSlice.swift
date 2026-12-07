import SwiftUI

struct PhoneDesignSlice: View {
    let studio: PhoneStudio
    let recipe: StudioFields

    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("phoneDesignFreeOrbit") private var freeOrbit = false
    @State private var presets: StudioProcessPresets?
    @State private var profile: Profile?
    @State private var job: Job?
    @State private var result: Result?
    @State private var issue: String?
    @State private var loadingProfiles = false
    @State private var reloadProfiles = 0
    @State private var layer = 0
    @State private var step = 0
    @State private var cumulative = true
    @State private var playing = false
    @State private var scope = PlaybackScope.whole
    @State private var speed = 1.0
    @State private var camera = StudioDesignToolpathCamera.isometric
    @State private var cameraRequest = 0
    @State private var showLayerEntry = false
    @State private var layerEntry = ""

    private enum Profile: Hashable {
        case standard(String)
        case saved(PhonePrintProfileOption)
    }

    private enum PlaybackScope: String, CaseIterable {
        case whole = "Whole toolpath"
        case layer = "Current layer"
        case build = "Layer by layer"
    }

    private struct Job {
        let id = UUID()
        let connection: UUID
        let fields: StudioFields
    }

    private struct Result {
        let connection: UUID
        let path: StudioDesignToolpath
    }

    private struct ProfileRequest: Equatable {
        let connection: UUID
        let online: Bool
        let revision: Int
    }

    private static let estimateTime: DateComponentsFormatter = {
        let formatter = DateComponentsFormatter()
        formatter.allowedUnits = [.hour, .minute, .second]
        formatter.maximumUnitCount = 2
        formatter.unitsStyle = .abbreviated
        return formatter
    }()

    private var machines: [String] {
        guard let presets, presets.projectExport == true else { return [] }
        return ["P2S", "P1S"].filter { !presets.processes(for: $0).isEmpty }
    }

    private var savedProfiles: [PhonePrintProfileOption] {
        let ids = Set(studio.records("preferences").compactMap { record -> Int? in
            guard let machine = record.fields["print_profile"]?.object?["machine"]?.string,
                  machines.contains(machine) else { return nil }
            return record.recordID
        })
        return PhonePrintProfilePicker.options(in: studio).filter { ids.contains($0.id) }
    }

    private var path: StudioDesignToolpath? {
        guard result?.connection == studio.connectionID else { return nil }
        return result?.path
    }

    var body: some View {
        let request = ProfileRequest(connection: studio.connectionID, online: studio.online, revision: reloadProfiles)
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                profileCard
                if let path, path.layers.indices.contains(layer) {
                    viewport(path)
                    transport(path)
                    estimates(path)
                }
            }
            .padding(16)
        }
        .background(PhoneColor.paper)
        .navigationTitle("Slice Preview")
        .task(id: request) { await loadProfiles(request) }
        .task(id: job?.id) {
            if let job { await runSlice(job) }
        }
        .task(id: playing) {
            if playing, let path { await play(path) }
        }
        .onChange(of: studio.connectionID) {
            playing = false
            job = nil
            result = nil
            profile = nil
            presets = nil
            issue = nil
        }
        .onChange(of: studio.online) {
            if !studio.online { job = nil }
        }
        .onChange(of: scenePhase) {
            if scenePhase != .active { playing = false }
        }
        .alert("Go to layer", isPresented: $showLayerEntry) {
            TextField("Layer number", text: $layerEntry)
            Button("Go") {
                guard let path, let number = Int(layerEntry), (1...path.layers.count).contains(number) else { return }
                selectLayer(number - 1, in: path)
            }
            .disabled(!(path.map { (1...$0.layers.count).contains(Int(layerEntry) ?? 0) } ?? false))
            Button("Cancel", role: .cancel) {}
        }
    }

    private var profileCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Slices on your Studio host", systemImage: "desktopcomputer")
                .font(.subheadline.weight(.semibold))
            if !machines.isEmpty {
                Picker("Print profile", selection: Binding(
                    get: { profile },
                    set: { profile = $0; beginSlice() }
                )) {
                    if profile == nil { Text("Choose profile").tag(Profile?.none) }
                    if case .some(.saved(let choice)) = profile, !savedProfiles.contains(choice) {
                        Text("Choose an updated profile").tag(profile)
                    }
                    ForEach(machines, id: \.self) { machine in
                        Text("\(machine) · Standard").tag(Optional(Profile.standard(machine)))
                    }
                    ForEach(savedProfiles) { option in
                        Text(option.title).tag(Optional(Profile.saved(option)))
                    }
                }
                .disabled(!studio.online)
            }
            if !studio.online {
                Text(path == nil ? "Connect to a Studio on your Mac or Linux computer to slice." :
                     "Showing the loaded slice. Reconnect to slice again.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if loadingProfiles {
                ProgressView("Loading print profiles…")
            } else if job != nil {
                ProgressView("Slicing on Studio…")
            } else if let issue {
                PhoneProblem(message: issue)
                Button("Try again") {
                    if machines.isEmpty { reloadProfiles += 1 }
                    else { beginSlice() }
                }
                .disabled(profile.map { selected in
                    if case .saved(let option) = selected { return !savedProfiles.contains(option) }
                    return false
                } ?? false)
            } else if presets != nil && machines.isEmpty {
                Text("Install Bambu Studio and its printer presets on this Studio host to preview slices.")
                    .font(.footnote).foregroundStyle(.secondary)
                Button("Check again") { reloadProfiles += 1 }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(15)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 20))
    }

    private func viewport(_ path: StudioDesignToolpath) -> some View {
        PhoneDesignToolpathView(path: path, layer: layer, cumulative: cumulative, step: step,
                               camera: camera, cameraRequest: cameraRequest, freeOrbit: freeOrbit)
            .frame(height: 300)
            .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 24))
            .clipShape(RoundedRectangle(cornerRadius: 24))
            .accessibilityLabel("Sliced extrusion paths")
            .overlay(alignment: .topTrailing) {
                Menu {
                    ForEach(StudioDesignToolpathCamera.allCases, id: \.self) { preset in
                        Button(preset.title) { camera = preset; cameraRequest += 1 }
                    }
                    Toggle("Free Orbit", isOn: $freeOrbit)
                } label: {
                    Label("Camera", systemImage: "cube")
                        .labelStyle(.iconOnly)
                        .font(.headline)
                        .frame(width: 44, height: 44)
                        .background(.regularMaterial, in: Circle())
                }
                .padding(12)
            }
    }

    private func transport(_ path: StudioDesignToolpath) -> some View {
        let moves = path.moveCount(layer: layer)
        let channel = path.channels.first { $0.id == path.channelID(layer: layer, step: step) }
        return VStack(alignment: .leading, spacing: 12) {
            Picker("Layer display", selection: Binding(get: { cumulative }, set: { value in
                playing = false
                cumulative = value
            })) {
                Text("Build up").tag(true)
                Text("Single layer").tag(false)
            }
            .pickerStyle(.segmented)

            LabeledContent("Layer") {
                Button {
                    playing = false
                    layerEntry = String(layer + 1)
                    showLayerEntry = true
                } label: {
                    Text("\(layer + 1) of \(path.layers.count) · \(millimeters(path.layers[layer].z))")
                        .monospacedDigit()
                }
                .accessibilityHint("Enter an exact layer number")
            }
            Slider(value: Binding(get: { Double(layer) }, set: { value in
                selectLayer(Int(value.rounded()), in: path)
            }), in: 0...Double(max(1, path.layers.count - 1)), step: 1, onEditingChanged: { active in
                if active { playing = false }
            })
                .disabled(path.layers.count <= 1)
                .accessibilityLabel("Layer")
                .accessibilityValue("\(layer + 1) of \(path.layers.count)")

            LabeledContent("Toolpath") { Text("\(step) of \(moves)").monospacedDigit() }
            Slider(value: Binding(get: { Double(step) }, set: { value in
                playing = false
                step = Int(value.rounded())
            }), in: 0...Double(max(1, moves)), step: 1, onEditingChanged: { active in
                if active { playing = false }
            })
                .tint(channel.map { PhoneColor.filament($0.color) } ?? PhoneColor.accent)
                .disabled(moves == 0)
                .accessibilityLabel("Toolpath")
                .accessibilityValue("\(step) of \(moves)")

            ViewThatFits(in: .horizontal) {
                HStack { playbackControls }
                VStack(alignment: .leading) { playbackControls }
            }
        }
        .font(.subheadline)
        .padding(15)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 20))
    }

    private func selectLayer(_ selected: Int, in path: StudioDesignToolpath) {
        guard path.layers.indices.contains(selected) else { return }
        playing = false
        layer = selected
        step = path.moveCount(layer: selected)
    }

    @ViewBuilder private var playbackControls: some View {
        Button(playing ? "Pause" : "Play", systemImage: playing ? "pause.fill" : "play.fill") { playing.toggle() }
            .buttonStyle(.borderedProminent)
        Picker("Playback range", selection: $scope) {
            ForEach(PlaybackScope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
        }
        .pickerStyle(.menu)
        .onChange(of: scope) { playing = false }
        Picker("Speed", selection: $speed) {
            ForEach([0.5, 1, 2, 4], id: \.self) { value in
                Text("\(value.formatted())×").tag(value)
            }
        }
        .pickerStyle(.menu)
    }

    private func estimates(_ path: StudioDesignToolpath) -> some View {
        let activeChannel = path.channelID(layer: layer, step: step)
        return VStack(alignment: .leading, spacing: 12) {
            Text("Plate estimate").font(.headline)
            LabeledContent("Print time", value: duration(path.seconds))
            let weights = path.channels.compactMap(\.grams)
            LabeledContent("Total filament", value: grams(weights.count == path.channels.count ? weights.reduce(0, +) : nil))
            if let breakdown = path.breakdown {
                LabeledContent("Model and supports", value: usage(breakdown.use["model"]))
                LabeledContent("Color-change purge", value: usage(breakdown.use["purge"]))
                LabeledContent("Prime tower", value: usage(breakdown.use["tower"]))
                if let changes = breakdown.changes { LabeledContent("Filament changes", value: changes.formatted()) }
                if !breakdown.featureSeconds.isEmpty {
                    DisclosureGroup("Time by feature") {
                        ForEach(breakdown.featureSeconds.keys.sorted(), id: \.self) { feature in
                            LabeledContent(feature, value: duration(breakdown.featureSeconds[feature]))
                                .padding(.top, 5)
                        }
                    }
                }
            }
            Divider()
            Text("Filaments").font(.headline)
            ForEach(path.channels, id: \.id) { channel in
                HStack(spacing: 9) {
                    Circle().fill(PhoneColor.filament(channel.color)).frame(width: 16, height: 16)
                        .overlay { Circle().strokeBorder(.primary.opacity(0.15)) }
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(channel.name)
                        if activeChannel == channel.id {
                            Text("At cursor").font(.caption).foregroundStyle(PhoneColor.accent)
                        }
                    }
                    Spacer()
                    Text(grams(channel.grams)).monospacedDigit()
                }
                .accessibilityElement(children: .combine)
            }
        }
        .font(.subheadline)
        .padding(15)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 20))
    }

    private func millimeters(_ value: Double) -> String {
        "\(value.formatted(.number.precision(.fractionLength(0...3)))) mm"
    }

    private func duration(_ seconds: Double?) -> String {
        guard let seconds, seconds.isFinite, seconds >= 0 else { return "—" }
        return Self.estimateTime.string(from: seconds) ?? "—"
    }

    private func grams(_ value: Double?) -> String {
        guard let value else { return "—" }
        return "\(value.formatted(.number.precision(.fractionLength(0...2)))) g"
    }

    private func usage(_ material: StudioDesignToolpath.Material?) -> String {
        let weight = grams(material?.grams)
        guard let volume = material?.volume else { return weight }
        return "\(weight) · \(volume.formatted(.number.precision(.fractionLength(0...1)))) mm³"
    }

    private func loadProfiles(_ request: ProfileRequest) async {
        guard request.online, let api = studio.api else { return }
        loadingProfiles = true
        defer {
            if request.connection == studio.connectionID && request.revision == reloadProfiles { loadingProfiles = false }
        }
        do {
            let choices: StudioProcessPresets = try await api.read("process-presets")
            try Task.checkCancellation()
            guard request.connection == studio.connectionID, studio.online else { return }
            presets = choices
            if profile == nil, let first = machines.first {
                let available = studio.records("devices").compactMap { $0.fields["model"]?.string }
                profile = .standard(available.first(where: { machines.contains($0) }) ?? first)
                beginSlice()
            }
        } catch where !Task.isCancelled && request.connection == studio.connectionID {
            issue = error.localizedDescription
        } catch {}
    }

    private func beginSlice() {
        guard studio.online, let profile else { return }
        playing = false
        var fields = recipe
        for key in ["standard_machine", "print_profile_id", "print_profile_version", "portable"] { fields.removeValue(forKey: key) }
        switch profile {
        case .standard(let machine):
            guard machines.contains(machine) else { return }
            fields["standard_machine"] = .string(machine)
        case .saved(let option):
            guard savedProfiles.contains(option) else { issue = PhonePrintProfileSelection.reviewMessage; return }
            fields["print_profile_id"] = .int(option.id)
            fields["print_profile_version"] = .int(option.revision)
        }
        issue = nil
        result = nil
        job = Job(connection: studio.connectionID, fields: fields)
    }

    private func runSlice(_ request: Job) async {
        guard request.connection == studio.connectionID, studio.online, let api = studio.api else { return }
        defer { if job?.id == request.id { job = nil } }
        do {
            let sliced = try await StudioDesignSliceClient.slice(request.fields, with: api.pinned(to: studio.studioID))
            try Task.checkCancellation()
            guard request.connection == studio.connectionID, job?.id == request.id else { return }
            layer = sliced.layers.count - 1
            step = sliced.moveCount(layer: layer)
            result = Result(connection: request.connection, path: sliced)
        } catch where !Task.isCancelled && request.connection == studio.connectionID && job?.id == request.id {
            if (error as? StudioAPIError)?.status == 404 {
                issue = "Update this Studio host to use Slice Preview."
            } else {
                issue = error.localizedDescription
            }
        } catch {}
    }

    private func play(_ path: StudioDesignToolpath) async {
        let playbackScope = scope
        let startLayer = layer
        let startOfLayer = startLayer == 0 ? 0 : path.layers[startLayer - 1].end
        let lower = playbackScope == .layer ? startOfLayer : 0
        let last = playbackScope == .layer ? path.layers[startLayer].end : path.moveCount
        var first = startOfLayer + step
        if first >= last { first = lower }
        let initial = path.distance(after: lower)
        let distance = path.distance(after: last) - initial
        let baseDuration = min(28, max(7, (path.seconds ?? 900) / 120))
        let span = playbackScope == .layer ? 4 : baseDuration
        let initialLayer = playbackScope == .build && startOfLayer + step >= last ? 0 : startLayer
        let clock = ContinuousClock()
        var lastFrame = clock.now
        var progress = if playbackScope == .build {
            Double(initialLayer) / Double(max(1, path.layers.count - 1))
        } else if distance > 0 {
            (path.distance(after: first) - initial) / distance
        } else {
            1.0
        }
        if playbackScope == .build { cumulative = true }
        while !Task.isCancelled && playing {
            let now = clock.now
            let elapsed = lastFrame.duration(to: now).components
            lastFrame = now
            progress = min(1, progress + (Double(elapsed.seconds) + Double(elapsed.attoseconds) * 1e-18) * speed / span)
            let current: Int
            let end: Int
            if playbackScope == .build {
                current = max(initialLayer, Int(Double(path.layers.count - 1) * progress))
                end = path.layers[current].end
            } else {
                end = progress == 1 ? last : path.end(atDistance: initial + progress * distance, between: first...last)
                current = playbackScope == .layer ? startLayer : path.layer(containingEnd: end)
            }
            let completed = end - (current == 0 ? 0 : path.layers[current - 1].end)
            if layer != current { layer = current }
            if step != completed { step = completed }
            if progress == 1 { playing = false; return }
            do { try await Task.sleep(for: .milliseconds(32)) } catch { return }
        }
    }
}
