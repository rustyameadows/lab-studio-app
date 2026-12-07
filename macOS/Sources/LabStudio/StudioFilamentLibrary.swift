import AppKit
import SwiftUI

struct StudioFilamentLibrary: View {
    let studio: StudioWorkspace
    let openCatalog: (() -> Void)?
    let add: () -> Void
    let edit: (StudioRecord) -> Void
    let remove: (StudioRecord) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focusedReel: String?
    @FocusState private var searchFocused: Bool
    @AppStorage("nativeLabStudioLibraryView") private var display: LibraryDisplay = .spools
    @State private var query = ""
    @State private var material = ""
    @State private var swatched: LibrarySwatchFilter = .all
    @State private var materials: [String: StudioFields] = [:]
    @State private var profiles: [String: StudioFields] = [:]
    @State private var hover: String?
    @State private var hoverExit: Task<Void, Never>?
    @State private var pointerReveal = false
    @State private var inspection: StudioReelInspectionRequest?
    @State private var heldReveal: String?
    @State private var viewport: CGSize = .zero
    @State private var reelReferences = StudioLibraryReelReferences()
    @State private var drag: (id: String, start: SIMD3<Float>)?
    @State private var dragRelease: (id: String, timestamp: TimeInterval)?
    @State private var turnedReels: [String: SIMD3<Float>] = [:]
    @State private var loadingFilament: StudioRecord?

    private var records: [StudioRecord] { studio.records("filaments") }
    private var revealed: String? { inspection == nil ? (hover ?? focusedReel) : heldReveal }

    var body: some View {
        GeometryReader { geometry in libraryScene(size: geometry.size) }
        .coordinateSpace(name: StudioLibraryInspectionPortal.coordinateSpace)
        .task(id: studio.online ? studio.api?.origin : nil) {
            guard studio.online, let api = studio.api else { return }
            do {
                let catalog: StudioFields = try await api.read("filament-catalog")
                try Task.checkCancellation()
                materials = catalogRows(catalog, key: "materials")
                profiles = catalogRows(catalog, key: "profiles")
            } catch {}
        }
        .onChange(of: display) { clearHover(); turnedReels = [:]; focusedReel = nil }
        .onChange(of: query) { clearHover() }
        .onChange(of: material) { clearHover() }
        .onChange(of: swatched) { clearHover() }
        .onChange(of: focusedReel) { _, _ in
            if hover == nil { pointerReveal = false }
        }
        .onDisappear { hoverExit?.cancel() }
        .sheet(item: $loadingFilament) { record in
            StudioFilamentLoadSheet(studio: studio, filament: record)
        }
    }

    private func libraryScene(size: CGSize) -> some View {
        let width = size.width + (size.width >= 800 ? 210 : 172)
        let gutter = min(64, max(20, width * 0.036))
        let bodyWidth = max(100, min(1680, size.width) - (2 * gutter))
        let all = records
        let filtered = filter(all)
        let filters = Set(all.map { $0.text("material") }.filter { !$0.isEmpty }).sorted()
        return ZStack {
            libraryScroll(all: all, filtered: filtered, filters: filters, bodyWidth: bodyWidth, width: width, height: size.height)
                .allowsHitTesting(inspection == nil)
                .accessibilityHidden(inspection != nil)
                .disabled(inspection != nil)
            if let inspection { inspectionPortal(inspection, size: size) }
        }
        .onChange(of: filters) { _, options in
            if !material.isEmpty, !options.contains(material) { material = "" }
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { viewport = $0 }
    }

    private func libraryScroll(all: [StudioRecord], filtered: [StudioRecord], filters: [String],
                               bodyWidth: CGFloat, width: CGFloat, height: CGFloat) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header(width: width, count: all.count)
                rule(height: 2)
                searchRow(filters).padding(.top, 12).padding(.bottom, 18)
                if filtered.isEmpty { emptyLibrary(all.isEmpty) }
                else { libraryLayout(filtered, bodyWidth: bodyWidth, width: width, height: height) }
            }
            .frame(width: bodyWidth, alignment: .leading)
            .padding(.top, 36)
            .padding(.bottom, 62)
            .frame(maxWidth: .infinity)
        }
        .background(.white)
        .foregroundStyle(.black)
        .environment(\.colorScheme, .light)
    }

    @ViewBuilder private func libraryLayout(_ filtered: [StudioRecord], bodyWidth: CGFloat, width: CGFloat, height: CGFloat) -> some View {
        switch display {
        case .spools, .swatches, .colors: gallery(filtered, width: bodyWidth, viewport: width)
        case .shelf: shelf(filtered, width: bodyWidth)
        case .wheel: wheel(filtered, width: bodyWidth, height: height)
        case .list: list(filtered, width: bodyWidth)
        }
    }

    private func inspectionPortal(_ selection: StudioReelInspectionRequest, size: CGSize) -> some View {
        StudioLibraryInspectionPortal(studio: studio, request: selection, size: size, source: {
            reelReferences.frame(selection.id)
        }, onDismiss: {
            dismissInspection(selection)
        })
        .id(selection.token)
        .foregroundStyle(.black)
        .environment(\.colorScheme, .light)
    }

    private func header(width: CGFloat, count: Int) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 14) {
                heading(width: width, count: count)
                Spacer(minLength: 0)
                headerActions
            }
            VStack(alignment: .leading, spacing: 12) {
                heading(width: width, count: count)
                headerActions
            }
        }
        .padding(.bottom, 24)
    }

    private func heading(width: CGFloat, count: Int) -> some View {
        let size = min(68, max(38, width * 0.045))
        return HStack(alignment: .firstTextBaseline, spacing: size * 0.20) {
            Text("Filament library")
                .font(libraryFont(size).weight(.semibold))
                .tracking(-size * 0.072)
                .fixedSize()
                .accessibilityAddTraits(.isHeader)
            Text(count, format: .number.grouping(.never))
                .font(libraryFont(min(22, max(16, width * 0.014))).weight(.semibold))
                .tracking(-0.8)
                .monospacedDigit()
                .accessibilityLabel("\(count) spools")
        }
    }

    private var headerActions: some View {
        HStack(spacing: 8) {
            Menu {
                ForEach(LibraryDisplay.allCases) { view in
                    if display == view {
                        Button(view.title, systemImage: "checkmark") { display = view }
                    } else {
                        Button(view.title) { display = view }
                    }
                }
            } label: {
                menuLabel(display.title, minimum: 91, height: 40)
                    .font(libraryFont(13).weight(.medium))
            }
            .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .accessibilityLabel("Library view, \(display.title)")
            if let openCatalog {
                Button("Filament catalog", action: openCatalog)
                    .buttonStyle(LibraryOutlineButton())
            }
            Button(action: add) {
                Label("Add filament", systemImage: "plus")
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(LibraryOutlineButton(filled: true))
            .keyboardShortcut("n", modifiers: .command)
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private func searchRow(_ filters: [String]) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { search; materialFilter(filters); swatchFilter }
            VStack(alignment: .leading, spacing: 8) {
                search
                HStack(spacing: 8) { materialFilter(filters); swatchFilter }
            }
        }
    }

    private var search: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass").font(libraryFont(15))
                .accessibilityHidden(true)
            TextField("Search filaments", text: $query, prompt: Text("Search color, material, brand…").foregroundStyle(.gray))
                .textFieldStyle(.plain)
                .font(libraryFont(14))
                .accessibilityLabel("Search filaments")
                .focused($searchFocused)
            if !query.isEmpty {
                Button("Clear search", systemImage: "xmark.circle.fill") { query = "" }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .frame(minWidth: 180, maxWidth: .infinity, minHeight: 38)
        .background(.white)
        .overlay(Rectangle().strokeBorder(.black))
    }

    private func materialFilter(_ filters: [String]) -> some View {
        Menu {
            Button("All materials") { material = "" }
            ForEach(filters, id: \.self) { option in
                Button(option) { material = option }
            }
        } label: {
            menuLabel(material.isEmpty ? "All materials" : material, minimum: 102, height: 38)
                .font(libraryFont(12))
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel("Filter by material")
    }

    private var swatchFilter: some View {
        Menu {
            ForEach(LibrarySwatchFilter.allCases) { option in
                Button(option.title) { swatched = option }
            }
        } label: {
            menuLabel(swatched.title, minimum: 137, height: 38)
                .font(libraryFont(12))
        }
        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
        .accessibilityLabel("Filter by swatch status")
    }

    private func menuLabel(_ title: String, minimum: CGFloat, height: CGFloat) -> some View {
        HStack(spacing: 8) {
            Text(title)
            Spacer(minLength: 0)
            Image(systemName: "chevron.down").font(.system(size: 8, weight: .medium))
        }
        .padding(.horizontal, 9)
        .frame(minWidth: minimum, minHeight: height)
        .background(.white)
        .overlay(Rectangle().strokeBorder(.black))
        .contentShape(Rectangle())
    }

    private func filter(_ rows: [StudioRecord]) -> [StudioRecord] {
        let terms = query.split(whereSeparator: \.isWhitespace).map(String.init)
        return rows.filter { row in
            guard material.isEmpty || row.text("material") == material else { return false }
            guard swatched == .all || row.flag("swatched") == (swatched == .done) else { return false }
            guard !terms.isEmpty else { return true }
            let search = ([row.title, row.text("material"), row.text("finish"), row.text("brand"), row.text("location"),
                           row.text("color"), row.text("code"), row.text("notes"), reference(row), detail(row)]
                          .filter { !$0.isEmpty }).joined(separator: " ")
            return terms.allSatisfy { search.localizedStandardContains($0) }
        }
    }

    private func gallery(_ rows: [StudioRecord], width: CGFloat, viewport: CGFloat) -> some View {
        let minimum: CGFloat = viewport >= 1450 ? 310 : 290
        let columns = max(1, Int((width + 20) / (minimum + 20)))
        let height = (width - CGFloat(columns - 1) * 20) / CGFloat(columns) / 1.5
        let items = Array(repeating: GridItem(.flexible(minimum: 0), spacing: 20), count: columns)
        return LazyVGrid(columns: items, alignment: .leading, spacing: 26) {
            ForEach(rows) { row in galleryCard(row, height: height) }
        }
    }

    private func galleryCard(_ row: StudioRecord, height: CGFloat) -> some View {
        let supportsOrbit = display == .spools
        let label = galleryCardContent(row, height: height)
        return Button {
            inspect(row, basePose: LibraryReelPose.gallery.camera(), hasReel: supportsOrbit)
        } label: { label }
        .buttonStyle(.plain)
        .focused($focusedReel, equals: row.id)
        .onHover { entered in
            if supportsOrbit { updateHover(row.id, entered: entered) }
        }
        .simultaneousGesture(reelDrag(row, variant: .gallery, roll: 0), isEnabled: supportsOrbit)
        .contextMenu { cardActions(row) }
        .accessibilityLabel([row.title, detail(row), reference(row)].filter { !$0.isEmpty }.joined(separator: ", "))
    }

    private func galleryCardContent(_ row: StudioRecord, height: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            galleryModel(row)
                .frame(maxWidth: .infinity)
                .frame(height: height)
                .accessibilityHidden(true)
            rule(height: 1)
            HStack(spacing: 8) {
                Text(row.title).font(libraryFont(17).weight(.semibold)).tracking(-0.60).lineLimit(2)
                Spacer(minLength: 0)
                if row.flag("pending") {
                    Image(systemName: "arrow.trianglehead.clockwise")
                        .font(libraryFont(11)).accessibilityLabel("Pending sync")
                }
                Text(reference(row)).font(libraryFont(12)).fixedSize()
            }
            .padding(.top, 9).padding(.bottom, 4)
            Text(detail(row)).font(libraryFont(12)).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    @ViewBuilder private func galleryModel(_ row: StudioRecord) -> some View {
        switch display {
        case .colors:
            Rectangle().fill(Color(studioHex: row.text("color")))
                .overlay(Rectangle().strokeBorder(.black))
        case .swatches:
            StudioLibrarySwatch(studio: studio, record: row)
                .allowsHitTesting(false)
        default:
            reelFace(row, variant: .gallery, roll: 0)
        }
    }

    private func shelf(_ rows: [StudioRecord], width: CGFloat) -> some View {
        let reelHeight = min(352, max(176, width * 0.26))
        let slotWidth = reelHeight * 0.31
        let openWidth = min(width, reelHeight * 1.34)
        let spread = (openWidth - slotWidth) / 2
        let fit = 1 + Int(floor((width - openWidth - reelHeight * 0.27) / slotWidth))
        let maxColumns = min(12, max(1, fit))
        let chunks = stride(from: 0, to: rows.count, by: maxColumns)
            .map { Array(rows[$0..<min($0 + maxColumns, rows.count)]) }
        return LazyVStack(spacing: 62) {
            ForEach(Array(chunks.enumerated()), id: \.offset) { _, row in
                let active = row.firstIndex { $0.id == revealed }
                HStack(spacing: 0) {
                    ForEach(Array(row.enumerated()), id: \.element.id) { index, record in
                        let offset = active.map { CGFloat((index - $0).signum()) * spread } ?? 0
                        shelfReel(record, height: reelHeight, variant: .shelf, roll: 0)
                            .frame(width: slotWidth, height: reelHeight)
                            .offset(x: offset)
                            .zIndex(Double(revealed == record.id ? row.count + 1 : row.count - index))
                    }
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.top, 12)
        .padding(.bottom, 72)
    }

    private func wheel(_ rows: [StudioRecord], width: CGFloat, height: CGFloat) -> some View {
        let scores = rows.map(LibraryColorScore.init)
        let chromatic = scores.filter { !$0.neutral }.sorted { ($0.hue, $0.lightness, $0.record.id) < ($1.hue, $1.lightness, $1.record.id) }
        let neutral = scores.filter(\.neutral).sorted { ($0.lightness, $0.record.id) < ($1.lightness, $1.record.id) }
        let available = max(100, height - 190)
        let sideStrips = !chromatic.isEmpty && !neutral.isEmpty && width >= 480 && width > available
        let share: CGFloat = !neutral.isEmpty && !sideStrips ? 0.74 : 0.92
        let size = min(sideStrips ? width * 0.63 : width, max(340, min(800, (available - 32) * share)))
        let ringCount = max(1, Int(ceil(Double(chromatic.count) / 22)))
        let neutralSize = size * 0.225
        let neutralPitch = neutralSize * 0.51
        let perStrip = max(1, 1 + Int(floor((size * 0.94 - neutralSize) / neutralPitch)))
        let sideCount = sideStrips ? min(neutral.count, ringCount * 2 * perStrip) : 0
        let below = Array(neutral.dropFirst(sideCount))
        return LazyVStack(spacing: 8) {
            if !chromatic.isEmpty {
                ForEach(0..<ringCount, id: \.self) { ring in
                    let first = Int((Double(ring * chromatic.count) / Double(ringCount)).rounded())
                    let last = Int((Double((ring + 1) * chromatic.count) / Double(ringCount)).rounded())
                    let left = Array(neutral.dropFirst(ring * 2 * perStrip).prefix(sideStrips ? perStrip : 0))
                    let right = Array(neutral.dropFirst((ring * 2 + 1) * perStrip).prefix(sideStrips ? perStrip : 0))
                    ZStack {
                        wheelRing(Array(chromatic[first..<last]), diameter: size, side: left + right)
                        if sideStrips {
                            wheelSide(left, direction: -1, diameter: size, reelSize: neutralSize, pitch: neutralPitch, width: width)
                            wheelSide(right, direction: 1, diameter: size, reelSize: neutralSize, pitch: neutralPitch, width: width)
                        }
                    }
                    .frame(width: sideStrips ? width : size, height: size)
                }
            }
            if !below.isEmpty {
                wheelNeutralRows(below, diameter: size, reelSize: neutralSize, pitch: neutralPitch)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 10)
        .padding(.bottom, 30)
    }

    private func wheelSide(_ records: [LibraryColorScore], direction: CGFloat, diameter: CGFloat,
                           reelSize: CGFloat, pitch: CGFloat, width: CGFloat) -> some View {
        let active = records.firstIndex { $0.id == revealed }
        return ZStack {
            ForEach(Array(records.enumerated()), id: \.element.id) { index, item in
                shelfReel(item.record, height: reelSize, variant: .wheel, roll: Float(direction * .pi / 2), label: false)
                    .frame(width: reelSize, height: reelSize)
                    .position(x: width / 2 + direction * diameter * 0.64,
                              y: diameter / 2 + (CGFloat(index) - CGFloat(records.count - 1) / 2) * pitch)
                    .offset(y: neutralShift(index: index, active: active, pitch: pitch))
                    .zIndex(revealed == item.id ? 2 : 0)
            }
        }
        .frame(width: width, height: diameter)
    }

    private func wheelNeutralRows(_ records: [LibraryColorScore], diameter: CGFloat, reelSize: CGFloat, pitch: CGFloat) -> some View {
        let count = max(1, 1 + Int(floor((diameter - reelSize) / pitch)))
        let rows = stride(from: 0, to: records.count, by: count)
            .map { Array(records[$0..<min($0 + count, records.count)]) }
        return LazyVStack(spacing: 0) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                let active = row.firstIndex { $0.id == revealed }
                HStack(spacing: 0) {
                    ForEach(Array(row.enumerated()), id: \.element.id) { index, item in
                        shelfReel(item.record, height: reelSize, variant: .wheel, roll: 0)
                            .frame(width: pitch, height: reelSize)
                            .offset(x: neutralShift(index: index, active: active, pitch: pitch))
                            .zIndex(revealed == item.id ? 2 : 0)
                    }
                }
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func neutralShift(index: Int, active: Int?, pitch: CGFloat) -> CGFloat {
        guard let active, active != index else { return 0 }
        let distance = index - active
        return CGFloat(distance.signum()) * pitch * 0.48 * max(0, 1 - CGFloat(abs(distance) - 1) / 3)
    }

    private func wheelRing(_ records: [LibraryColorScore], diameter: CGFloat, side: [LibraryColorScore]) -> some View {
        let radius = diameter * 0.345
        let step = 2 * CGFloat.pi / CGFloat(max(1, records.count))
        let size = min(diameter * 0.29, radius * step * 2.05)
        let active = records.firstIndex { $0.id == revealed }
        return ZStack {
            ForEach(Array(records.enumerated()), id: \.element.id) { index, item in
                let angle = CGFloat(index) * step
                let shift = wheelShift(index: index, active: active, count: records.count, step: step)
                shelfReel(item.record, height: size, variant: .wheel, roll: Float(angle), label: false)
                    .frame(width: size, height: size)
                    .position(x: diameter / 2 + radius * sin(angle), y: diameter / 2 - radius * cos(angle))
                    .offset(x: radius * (sin(angle + shift) - sin(angle)), y: radius * (cos(angle) - cos(angle + shift)))
                    .zIndex(revealed == item.id ? 2 : 0)
            }
            if let current = (records + side).first(where: { $0.id == revealed }) {
                VStack(spacing: 3) {
                    Text(current.record.title).font(libraryFont(20).weight(.semibold)).tracking(-0.8)
                    Text(detail(current.record)).font(libraryFont(12))
                }
                .multilineTextAlignment(.center)
                .frame(width: diameter * 0.51)
                .allowsHitTesting(false)
                .transition(.identity)
            }
        }
        .frame(width: diameter, height: diameter)
    }

    private var revealMotion: Animation { .timingCurve(0.23, 1, 0.32, 1, duration: 0.22) }

    private func updateHover(_ id: String, entered: Bool) {
        guard inspection == nil, drag == nil else { return }
        if entered {
            hoverExit?.cancel()
            guard hover != id else { return }
            pointerReveal = !reduceMotion
            withAnimation(reduceMotion ? nil : revealMotion) { hover = id }
        } else if hover == id {
            hoverExit?.cancel()
            hoverExit = Task { @MainActor in
                await Task.yield()
                guard !Task.isCancelled, hover == id, inspection == nil else { return }
                pointerReveal = !reduceMotion
                withAnimation(reduceMotion ? nil : revealMotion) {
                    hover = nil
                    if display == .shelf || display == .wheel { turnedReels.removeValue(forKey: id) }
                }
            }
        }
    }

    private func clearHover() {
        hoverExit?.cancel()
        hoverExit = nil
        pointerReveal = false
        hover = nil
        drag = nil
    }

    private func inspect(_ record: StudioRecord, basePose: SIMD3<Float>, hasReel: Bool) {
        guard inspection == nil, drag == nil else { return }
        if let release = dragRelease, release.id == record.id, let event = NSApp.currentEvent,
           event.timestamp == release.timestamp { return }
        let activation = NSApp.currentEvent?.type
        let pointer = activation == .leftMouseDown || activation == .leftMouseUp
        let reference = hasReel ? reelReferences.viewport(record.id) : nil
        let pose = reference?.pose ?? basePose
        let frame = reelReferences.frame(record.id)
        let origin: CGRect? = if pointer, !reduceMotion, reference?.pose != nil, let frame,
                        StudioReelMotion.visible(frame, within: CGRect(origin: .zero, size: viewport)) { frame }
                     else { nil }
        hoverExit?.cancel()
        heldReveal = revealed
        inspection = StudioReelInspectionRequest(record: record, carrier: profile(record), pose: pose,
                                                  origin: origin, pointer: pointer)
    }

    private func dismissInspection(_ selection: StudioReelInspectionRequest) {
        guard inspection?.token == selection.token else { return }
        let id = selection.id
        inspection = nil
        clearHover()
        heldReveal = nil
        Task { @MainActor in
            await Task.yield()
            guard inspection == nil else { return }
            if filter(records).contains(where: { $0.id == id }) { focusedReel = id }
            else { searchFocused = true }
        }
    }

    private func reelFace(_ record: StudioRecord, variant: LibraryReelPose, roll: Float) -> some View {
        let hidden = inspection?.id == record.id && inspection?.origin != nil && !reduceMotion
        return StudioFilamentReel(record: record, profile: profile(record), interactive: false,
                                  pose: variant, highlighted: revealed == record.id, roll: roll,
                                  initialPose: turnedReels[record.id],
                                  motion: StudioReelPreviewMotion(
                                    turnDuration: pointerReveal && variant != .gallery && drag == nil ? StudioReelMotion.turnDuration : nil,
                                    hovering: hover == record.id && inspection == nil && turnedReels[record.id] == nil,
                                    suspended: inspection != nil,
                                    reference: reelReferences.viewport(record.id)),
                                  watchScroll: true)
            .opacity(hidden ? 0.001 : 1)
            .allowsHitTesting(false)
            .onGeometryChange(for: CGRect.self) { proxy in
                proxy.frame(in: .named(StudioLibraryInspectionPortal.coordinateSpace))
            } action: { frame in reelReferences.update(record.id, frame: frame) }
            .onDisappear { reelReferences.remove(record.id) }
    }

    private func reelDrag(_ record: StudioRecord, variant: LibraryReelPose, roll: Float) -> some Gesture {
        DragGesture(minimumDistance: 6, coordinateSpace: .named(StudioLibraryInspectionPortal.coordinateSpace))
            .onChanged { value in
                guard inspection == nil, drag == nil || drag?.id == record.id else { return }
                if drag == nil {
                    hoverExit?.cancel()
                    pointerReveal = false
                    hover = record.id
                    let fallback = variant.camera(highlighted: true, roll: roll)
                    let start = reelReferences.viewport(record.id).pose ?? turnedReels[record.id] ?? fallback
                    drag = (record.id, start)
                }
                if let drag {
                    turnedReels[record.id] = StudioReelMotion.orbit(from: drag.start, displacement: value.translation)
                }
            }
            .onEnded { _ in
                guard drag?.id == record.id else { return }
                dragRelease = NSApp.currentEvent.map { (record.id, $0.timestamp) }
                drag = nil
            }
    }

    private func wheelShift(index: Int, active: Int?, count: Int, step: CGFloat) -> CGFloat {
        guard let active, index != active else { return 0 }
        var distance = index - active
        if Double(abs(distance)) > Double(count) / 2 { distance -= distance.signum() * count }
        guard abs(distance) * 2 != count else { return 0 }
        return CGFloat(distance.signum()) * min(0.34, step * 0.52) * max(0, 1 - CGFloat(abs(distance) - 1) / 3)
    }

    private func shelfReel(_ record: StudioRecord, height: CGFloat, variant: LibraryReelPose, roll: Float,
                           label: Bool = true) -> some View {
        Button {
            inspect(record, basePose: variant.camera(highlighted: revealed == record.id, roll: roll), hasReel: true)
        } label: {
            reelFace(record, variant: variant, roll: roll)
                .frame(width: height * 1.08, height: height)
                .accessibilityHidden(true)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contentShape(.interaction, LibraryReelHitArea(variant: variant, roll: roll))
        .focused($focusedReel, equals: record.id)
        .onHover { updateHover(record.id, entered: $0) }
        .simultaneousGesture(reelDrag(record, variant: variant, roll: roll))
        .overlay(alignment: .bottom) {
            if label && revealed == record.id {
                VStack(spacing: 3) {
                    Text(record.title).font(libraryFont(18).weight(.semibold)).tracking(-0.72)
                    Text(detail(record)).font(libraryFont(12))
                }
                .frame(width: height * 0.9)
                .offset(y: 37)
                .transition(.identity)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }
        }
        .contextMenu { cardActions(record) }
        .accessibilityLabel(record.title + ", " + detail(record))
    }

    private func list(_ rows: [StudioRecord], width: CGFloat) -> some View {
        let shares: [CGFloat] = [0.33, 0.15, 0.25, 0.13, 0.14]
        let available = max(120, width - 32)
        let widths = shares.map { available * $0 }
        return LazyVStack(alignment: .leading, spacing: 0) {
            rule(height: 1)
            HStack(spacing: 8) {
                ForEach(Array(zip(["Spool", "Material", "Location", "Remaining", "Swatch"], widths).enumerated()),
                        id: \.offset) { _, column in
                    Text(column.0).font(libraryFont(12).weight(.semibold))
                        .frame(width: column.1, alignment: .leading)
                }
            }
            .padding(.vertical, 12)
            rule(height: 1)
            ForEach(rows) { row in
                Button {
                    inspect(row, basePose: LibraryReelPose.gallery.camera(), hasReel: false)
                } label: {
                    HStack(spacing: 8) {
                        HStack(spacing: 11) {
                            Circle().strokeBorder(Color(studioHex: row.text("color")), lineWidth: 4)
                                .frame(width: 20, height: 20)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(row.title).font(libraryFont(15).weight(.semibold)).lineLimit(1)
                                Text([reference(row), row.text("brand"), row.text("finish")].filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(libraryFont(11)).lineLimit(1)
                            }
                        }
                        .frame(width: widths[0], alignment: .leading)
                        listValue(row.text("material"), width: widths[1])
                        listValue(row.text("location").isEmpty ? "—" : row.text("location"), width: widths[2])
                        listValue(row.fields["grams"]?.int.map { "\($0) g" } ?? "—", width: widths[3])
                        listValue(row.flag("swatched") ? "Swatched" : "To swatch", width: widths[4])
                    }
                    .padding(.vertical, 12)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .focused($focusedReel, equals: row.id)
                .contextMenu { cardActions(row) }
                rule(height: 1)
            }
        }
    }

    private func listValue(_ value: String, width: CGFloat) -> some View {
        Text(value).font(libraryFont(13)).lineLimit(1).frame(width: width, alignment: .leading)
    }

    private func emptyLibrary(_ hasNoSpools: Bool) -> some View {
        VStack(spacing: 8) {
            rule(height: 1)
            Spacer(minLength: 36)
            Image(systemName: hasNoSpools ? "circle.circle" : "magnifyingglass").font(libraryFont(26))
            Text(hasNoSpools ? "No spools yet" : "No matching spools")
                .font(libraryFont(23).weight(.semibold)).tracking(-1.1)
            Text(hasNoSpools ? "Add a spool with its material and color, or start with a photo of its label."
                 : "Try a different search or clear your filters.").font(libraryFont(14))
            Button(hasNoSpools ? "Add your first spool" : "Clear filters") {
                if hasNoSpools { add() }
                else { query = ""; material = ""; swatched = .all }
            }
            .buttonStyle(.plain)
            .font(libraryFont(13).weight(.medium))
            .underline()
            Spacer(minLength: 36)
            rule(height: 1)
        }
        .frame(minHeight: 245)
        .multilineTextAlignment(.center)
    }

    @ViewBuilder private func cardActions(_ record: StudioRecord) -> some View {
        Button("Load filament…", systemImage: "printer") { loadingFilament = record }
            .disabled(record.recordID == nil || !studio.records("devices").contains(where: {
                $0.recordID != nil && !$0.flag("pending")
            }))
        Divider()
        Button("Edit filament…", systemImage: "pencil") { edit(record) }.disabled(record.flag("pending"))
        Button("Delete…", systemImage: "trash", role: .destructive) { remove(record) }.disabled(record.flag("pending"))
    }

    private func rule(height: CGFloat) -> some View {
        Rectangle().fill(.black).frame(height: height).accessibilityHidden(true)
    }

    private func profile(_ row: StudioRecord) -> StudioFields? { profiles[row.text("profile_id")] }

    private func detail(_ row: StudioRecord) -> String {
        let product = materials[row.text("material_id")]
        let line = product?["name"]?.string ?? row.text("material")
        let maker = product?["maker"]?.string ?? profile(row)?["maker"]?.string ?? ""
        let diameter = row.fields["diameter_mm"]?.number.map { $0.formatted(.number.locale(Locale(identifier: "en_US_POSIX"))) + " mm" } ?? ""
        let finish = row.text("finish")
        let alreadyInLine = line.lowercased().split(whereSeparator: { $0 == " " || $0 == "-" }).contains(Substring(finish.lowercased()))
        let brand = row.text("brand").isEmpty && maker != "Other" ? maker : row.text("brand")
        return [line, diameter, brand, alreadyInLine ? "" : finish, row.text("location")].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func reference(_ row: StudioRecord) -> String {
        row.recordID.map { String(format: "F-%04lld", Int64($0)) } ?? ""
    }

    private func catalogRows(_ catalog: StudioFields, key: String) -> [String: StudioFields] {
        Dictionary((catalog[key]?.array ?? []).compactMap { row in
            guard let item = row.object, let id = item["id"]?.string else { return nil }
            return (id, item)
        }, uniquingKeysWith: { first, _ in first })
    }
}

private struct StudioFilamentLoadSheet: View {
    let studio: StudioWorkspace
    let filament: StudioRecord

    @Environment(\.dismiss) private var dismiss
    @State private var printerID = ""
    @State private var slot = "rear"
    @State private var working = false
    @State private var issue: String?

    private var printers: [StudioRecord] { studio.records("devices").filter { $0.recordID != nil && !$0.flag("pending") } }
    private var printer: StudioRecord? { printers.first { $0.id == printerID } ?? printers.first }
    private var slots: [String] {
        printer?.text("accessory") == "ams-2-pro" ? ["ams1", "ams2", "ams3", "ams4", "rear"] : ["rear"]
    }
    private var current: StudioRecord? {
        guard let assigned = printer?.fields["loads"]?.object?[slot]?.int else { return nil }
        return studio.records("filaments").first { $0.recordID == assigned }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Load filament").font(.title2.weight(.semibold))
            Text(filament.title).foregroundStyle(.secondary)
            Picker("Printer", selection: Binding(get: { printer?.id ?? "" }, set: { printerID = $0 })) {
                ForEach(printers) { record in Text(record.title).tag(record.id) }
            }
            Picker("Slot", selection: $slot) {
                ForEach(slots, id: \.self) { name in
                    Text(name == "rear" ? "Rear spool" : "AMS bay " + String(name.suffix(1))).tag(name)
                }
            }
            Text(current.map { "Recorded in this slot: " + $0.title } ?? "This slot is empty in your studio.")
                .font(.callout).foregroundStyle(.secondary)
            if let issue { Label(issue, systemImage: "exclamationmark.circle").foregroundStyle(.orange) }
            HStack {
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Record Load") { Task { await save() } }.keyboardShortcut(.defaultAction)
                    .buttonStyle(.borderedProminent)
                    .disabled(printer == nil || current?.id == filament.id || working)
            }
        }
        .padding(20)
        .frame(width: 410)
        .interactiveDismissDisabled(working)
        .onChange(of: slots) { if !slots.contains(slot) { slot = "rear" } }
    }

    private func save() async {
        guard let printer, let filamentID = filament.recordID, slots.contains(slot), !working else { return }
        working = true
        defer { working = false }
        var fields = printer.fields
        var loads = fields["loads"]?.object ?? [:]
        loads[slot] = .int(filamentID)
        fields["loads"] = .object(loads)
        do {
            try await studio.save(collection: "devices", record: printer, fields: fields)
            dismiss()
        } catch { issue = error.localizedDescription }
    }
}

struct StudioFilamentReel: View {
    let record: StudioRecord
    let profile: StudioFields?
    let interactive: Bool
    var pose: LibraryReelPose = .gallery
    var highlighted = false
    var roll: Float = 0
    var initialPose: SIMD3<Float>? = nil
    var motion = StudioReelPreviewMotion()
    var watchScroll = false
    @State private var visible = true

    private var visibleMotion: StudioReelPreviewMotion {
        var visibleMotion = motion
        visibleMotion.suspended = motion.suspended || (watchScroll && !visible)
        return visibleMotion
    }

    var body: some View {
        let grams = record.fields["grams"]?.number
        let capacity = profile?["net_g"]?.number ?? 1000
        let appearance = profile?["appearance"]?.object ?? [:]
        let profileKind = [profile?["format"]?.string, appearance["face"]?.string, appearance["core"]?.string]
            .compactMap { $0 }.joined(separator: " ")
        StudioSpoolPreview(
            colorHex: record.text("color", fallback: "#888888"),
            finish: record.text("finish"),
            fill: grams.map { $0 / max(1, capacity) },
            interactive: interactive,
            carrierHex: appearance["tone"]?.string,
            carrierKind: profileKind.isEmpty ? "unverified" : profileKind,
            filamentDiameter: record.fields["diameter_mm"]?.number,
            reelDiameter: profile?["published_mm"]?.object?["outer"]?.number
                ?? profile?["estimated_mm"]?.object?["outer"]?.number,
            profileJSON: profile.flatMap { try? JSONEncoder().encode($0) },
            remainingGrams: grams,
            previewPose: initialPose ?? pose.camera(highlighted: highlighted, roll: roll),
            motion: visibleMotion
        )
        .onScrollVisibilityChange(threshold: 0.01) { if watchScroll { visible = $0 } }
    }
}

nonisolated enum LibraryReelPose {
    case gallery, shelf, wheel

    func camera(highlighted: Bool = false, roll: Float = 0) -> SIMD3<Float> {
        switch self {
        case .gallery: [-0.68, -0.28, 0]
        case .shelf: highlighted ? [-0.55, -0.12, 0] : [-1.28, -0.035, 0]
        case .wheel: highlighted ? [-0.55, -0.12, 0] : [-1.49, -0.035, roll]
        }
    }
}

private nonisolated struct LibraryReelHitArea: Shape {
    let variant: LibraryReelPose
    let roll: Float

    func path(in rect: CGRect) -> Path {
        guard variant == .wheel, rect.width > rect.height * 0.62 else { return Path(rect) }
        let plate = CGRect(x: -rect.height * 0.17, y: -rect.height * 0.47,
                           width: rect.height * 0.34, height: rect.height * 0.94)
        return Path(roundedRect: plate, cornerRadius: rect.height * 0.14)
            .applying(CGAffineTransform(rotationAngle: CGFloat(roll)))
            .applying(CGAffineTransform(translationX: rect.midX, y: rect.midY))
    }
}

private struct StudioLibrarySwatch: View {
    let studio: StudioWorkspace
    let record: StudioRecord

    @State private var mesh: Data?
    @State private var failed = false

    private var colors: [String] {
        let body = record.text("color", fallback: "#888888")
        if let accent = studio.swatchStyle["text_filament"]?.int,
           let row = studio.records("filaments").first(where: { $0.recordID == accent }) {
            return [body, row.text("color", fallback: "#EEEEEE")]
        }
        return [body]
    }

    var body: some View {
        Group {
            if let mesh {
                StudioSTLPreview(data: mesh, colorHex: record.text("color", fallback: "#888888"), partColors: colors)
            } else if !studio.online || failed {
                Rectangle().fill(Color(studioHex: record.text("color"))).aspectRatio(1.5, contentMode: .fit)
                    .frame(maxWidth: 110)
            } else {
                ProgressView().controlSize(.small)
            }
        }
        .task(id: SwatchRequest(origin: studio.online ? studio.api?.origin : nil, record: record.version,
                                style: studio.swatchStyle["version"]?.int)) {
            mesh = nil
            failed = false
            guard studio.online, let api = studio.api, let id = record.recordID else { return }
            do {
                var request: StudioFields = ["filament_id": .int(id)]
                if let version = studio.swatchStyle["version"] { request["house_version"] = version }
                let response = try await api.transfer("previews/swatch", method: "POST", body: JSONEncoder().encode(request))
                try Task.checkCancellation()
                mesh = response.data
            } catch where !Task.isCancelled { failed = true }
            catch {}
        }
    }
}

private struct SwatchRequest: Equatable {
    let origin: URL?
    let record: Int?
    let style: Int?
}

private struct LibraryColorScore: Identifiable {
    let record: StudioRecord
    let hue: Double
    let lightness: Double
    let neutral: Bool
    var id: String { record.id }

    init(_ record: StudioRecord) {
        self.record = record
        let rgb = UInt32(record.text("color").dropFirst(), radix: 16) ?? 0x888888
        let red = Double((rgb >> 16) & 255) / 255
        let green = Double((rgb >> 8) & 255) / 255
        let blue = Double(rgb & 255) / 255
        let high = max(red, green, blue)
        let low = min(red, green, blue)
        let chroma = high - low
        let value = (high + low) / 2
        lightness = value
        let saturation = chroma == 0 ? 0 : chroma / (1 - abs(2 * value - 1))
        neutral = chroma < 0.045 || saturation < 0.13
        if chroma == 0 { hue = 0 }
        else if high == red { hue = ((green - blue) / chroma * 60 + 360).truncatingRemainder(dividingBy: 360) }
        else if high == green { hue = (2 + (blue - red) / chroma) * 60 }
        else { hue = (4 + (red - green) / chroma) * 60 }
    }
}

private enum LibraryDisplay: String, CaseIterable, Identifiable {
    case spools, shelf, wheel, swatches, colors, list
    var id: String { rawValue }

    var title: String {
        switch self {
        case .spools: "Spools"
        case .shelf: "Spool shelf"
        case .wheel: "Spool color wheel"
        case .swatches: "Swatches"
        case .colors: "Colors"
        case .list: "List"
        }
    }
}

private enum LibrarySwatchFilter: String, CaseIterable, Identifiable {
    case all, todo, done
    var id: String { rawValue }
    var title: String {
        switch self {
        case .all: "All swatch statuses"
        case .todo: "To swatch"
        case .done: "Swatched"
        }
    }
}

private struct LibraryOutlineButton: ButtonStyle {
    var filled = false

    func makeBody(configuration: Configuration) -> some View {
        let dark = filled != configuration.isPressed
        configuration.label
            .font(libraryFont(13).weight(.medium))
            .foregroundStyle(dark ? .white : .black)
            .padding(.horizontal, 15)
            .frame(minHeight: 40)
            .background(dark ? .black : .white)
            .overlay(Rectangle().strokeBorder(.black))
            .fixedSize()
    }
}

private func libraryFont(_ size: CGFloat) -> Font { .custom("Helvetica Neue", size: size) }
