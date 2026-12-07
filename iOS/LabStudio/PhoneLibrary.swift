import SwiftUI
import UIKit

struct PhoneLibrary: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var query = ""
    @State private var material = ""
    @State private var swatched = PhoneSwatchFilter.all
    @AppStorage("phoneLibraryLayout") private var layout = PhoneLibraryLayout.spools
    @State private var activeID: String?
    @State private var adding = false

    private var all: [StudioRecord] { studio.records("filaments") }
    private var results: [StudioRecord] {
        StudioFilamentSearch(query, material: material).filter(all.filter(swatched.accepts), catalog: studio.catalog)
    }

    var body: some View {
        let matching = results
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                if studio.hasStudio && !studio.online {
                    PhoneTag(title: "Offline copy", icon: "wifi.slash")
                }
                heading
                filterBar
                if matching.isEmpty { empty }
                else { presentation(matching) }
            }
            .padding(.horizontal, 18).padding(.top, 12).padding(.bottom, 28)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search your filaments")
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Materials")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Add filament", systemImage: "plus") { adding = true }
                    .labelStyle(.iconOnly)
            }
        }
        .sheet(isPresented: $adding) { PhoneFilamentEditor() }
        .refreshable { await studio.refresh(force: true) }
        .sensoryFeedback(.selection, trigger: layout)
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 12) {
            PhoneHeading(title: "Filament library", detail: "\(all.count) \(all.count == 1 ? "spool" : "spools") · \(all.filter { $0.flag("swatched") }.count) swatched")
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 16) { libraryLinks }
                VStack(alignment: .leading, spacing: 12) { libraryLinks }
            }
            .font(.subheadline.weight(.semibold))
        }
    }

    @ViewBuilder private var libraryLinks: some View {
        NavigationLink { PhoneCatalog() } label: {
            Label("Filament catalog", systemImage: "square.grid.2x2")
        }
        NavigationLink { PhoneSurfaces() } label: {
            Label("Surface library", systemImage: "square.3.layers.3d")
        }
        NavigationLink { PhoneSpoolMaker() } label: {
            Label("Spool maker", systemImage: "circle.hexagongrid")
        }
    }

    private var filterBar: some View {
        let menuLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 9))
            : AnyLayout(HStackLayout(spacing: 9))
        return menuLayout {
            Menu {
                Picker("Library view", selection: $layout) {
                    ForEach(PhoneLibraryLayout.allCases) { option in Label(option.title, systemImage: option.symbol).tag(option) }
                }
            } label: { Label(layout.title, systemImage: layout.symbol) }
            .accessibilityIdentifier("filament-library-view")
            if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 0) }
            filters
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .font(.subheadline.weight(.medium))
        .buttonStyle(.bordered)
    }

    private var filters: some View {
        let selections = [material, swatched == .all ? "" : swatched.rawValue].filter { !$0.isEmpty }
        return Menu {
            Picker("Material", selection: $material) {
                Text("All materials").tag("")
                ForEach(Array(Set(all.map { $0.text("material") }).subtracting([""])).sorted(), id: \.self) { Text($0).tag($0) }
            }
            Picker("Swatch status", selection: $swatched) {
                ForEach(PhoneSwatchFilter.allCases) { Text($0.rawValue).tag($0) }
            }
        } label: {
            Label("Filters", systemImage: selections.isEmpty ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityValue(selections.joined(separator: ", "))
    }

    @ViewBuilder private func presentation(_ results: [StudioRecord]) -> some View {
        switch layout {
        case .spools:
            if let selected = results.first(where: { $0.id == activeID }) ?? results.first {
                PhoneReelHero(row: selected)
                selectionRail(rows: results)
            }
        case .wheel:
            PhoneColorWheel(rows: results, selected: $activeID)
        case .shelf:
            ScrollView(.horizontal) {
                LazyHStack(spacing: 14) {
                    ForEach(results) { row in
                        PhoneReelHero(row: row, interactive: false)
                            .containerRelativeFrame(.horizontal, count: 1, span: 1, spacing: 14)
                    }
                }.scrollTargetLayout()
            }
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
        case .swatches:
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 138), spacing: 12)], spacing: 12) {
                ForEach(results) { row in
                    NavigationLink { PhoneFilamentDetail(row: row, initialMode: .swatch) } label: {
                        VStack(alignment: .leading, spacing: 9) {
                            RoundedRectangle(cornerRadius: 16).fill(PhoneColor.filament(row.text("color")).gradient)
                                .frame(height: 76)
                                .overlay(alignment: .topTrailing) {
                                    if row.flag("swatched") {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(PhoneColor.accent)
                                            .padding(4).background(PhoneColor.panel, in: Circle())
                                            .padding(7).accessibilityLabel("Swatched")
                                    }
                                }
                            Text(row.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                            Text(row.text("material")).font(.caption).foregroundStyle(.secondary)
                        }.padding(11).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 19))
                    }.buttonStyle(.plain)
                        .modifier(PhoneFilamentLoadMenu(filament: row))
                }
            }
        case .colors:
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 12)], spacing: 15) {
                ForEach(results) { row in
                    NavigationLink { PhoneFilamentDetail(row: row) } label: {
                        VStack(spacing: 6) {
                            Circle().fill(PhoneColor.filament(row.text("color"))).frame(width: 47, height: 47)
                                .overlay(Circle().strokeBorder(PhoneColor.ink.opacity(0.22)))
                            Text(row.title).font(.caption).lineLimit(1)
                        }.frame(maxWidth: .infinity)
                    }.buttonStyle(.plain)
                        .modifier(PhoneFilamentLoadMenu(filament: row))
                }
            }
        case .list:
            VStack(spacing: 0) {
                ForEach(results) { row in
                    NavigationLink { PhoneFilamentDetail(row: row) } label: { PhoneFilamentRow(row: row).padding(.vertical, 8) }
                        .buttonStyle(.plain)
                        .modifier(PhoneFilamentLoadMenu(filament: row))
                    if row.id != results.last?.id { Divider() }
                }
            }.padding(.horizontal, 13).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 19))
        }
    }

    private func selectionRail(rows: [StudioRecord]) -> some View {
        ScrollView(.horizontal) {
            LazyHStack(spacing: 9) {
                ForEach(rows) { row in
                    Button { activeID = row.id } label: {
                        HStack(spacing: 7) {
                            Circle().fill(PhoneColor.filament(row.text("color"))).frame(width: 23, height: 23)
                            Text(row.title).font(.caption.weight(.semibold)).lineLimit(1)
                        }
                        .padding(.horizontal, 9).frame(minHeight: 44)
                        .background(row.id == (activeID ?? rows.first?.id) ? PhoneColor.selection : PhoneColor.panel, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(row.id == (activeID ?? rows.first?.id) ? .isSelected : [])
                    .modifier(PhoneFilamentLoadMenu(filament: row))
                }
            }
        }
        .scrollIndicators(.hidden)
        .sensoryFeedback(.selection, trigger: activeID)
    }

    private var empty: some View {
        ContentUnavailableView {
            Label(all.isEmpty ? "Your shelves are empty" : "No matching filaments", systemImage: "circle.hexagongrid")
        } description: {
            Text(all.isEmpty ? "Add a spool or choose one from the catalog." : "Try another search or clear the filters.")
        } actions: {
            if all.isEmpty {
                Button("Add filament") { adding = true }
                    .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill)
            }
            else { Button("Clear filters") { query = ""; material = ""; swatched = .all }.buttonStyle(.bordered) }
        }
    }
}

private enum PhoneLibraryLayout: String, CaseIterable, Identifiable {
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
    var symbol: String {
        switch self {
        case .spools: "circle.hexagongrid"
        case .shelf: "rectangle.split.3x1"
        case .wheel: "circle.hexagongrid.fill"
        case .swatches: "square.grid.2x2"
        case .colors: "paintpalette"
        case .list: "list.bullet"
        }
    }
}

private enum PhoneSwatchFilter: String, CaseIterable, Identifiable {
    case all = "Any swatch status", needed = "To swatch", printed = "Swatched"
    var id: String { rawValue }
    func accepts(_ row: StudioRecord) -> Bool { self == .all || (row.flag("swatched") == (self == .printed)) }
}

struct PhoneFilamentRow: View {
    let row: StudioRecord

    var body: some View {
        HStack(spacing: 11) {
            Circle().fill(PhoneColor.filament(row.text("color"))).frame(width: 29, height: 29)
                .overlay(Circle().strokeBorder(PhoneColor.ink.opacity(0.22)))
            VStack(alignment: .leading, spacing: 3) {
                Text(row.title).font(.subheadline.weight(.semibold))
                Text([row.text("material"), row.text("brand")].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 4)
            if row.flag("pending") { Image(systemName: "arrow.triangle.2.circlepath").accessibilityLabel("Pending sync") }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .foregroundStyle(PhoneColor.ink)
    }
}

struct PhoneReel: View {
    @Environment(PhoneStudio.self) private var studio
    let row: StudioRecord
    var interactive = true
    var thumbnailRoll: Float? = nil
    var reveal: StudioReelReveal? = nil

    var body: some View {
        let profileID = row.text("profile_id")
        StudioSpoolPreview(colorHex: row.text("color", fallback: "#888888"), finish: row.text("finish"),
                           fill: nil, interactive: interactive, filamentDiameter: row.fields["diameter_mm"]?.number,
                           profileJSON: studio.profileData(profileID), remainingGrams: row.fields["grams"]?.number,
                           motion: .init(reveal: reveal), profileID: profileID, thumbnailRoll: thumbnailRoll,
                           modelLabel: String(localized: "\(row.title) model"))
    }
}

private struct PhoneReelHero: View {
    let row: StudioRecord
    var interactive = true

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PhoneReel(row: row, interactive: interactive, reveal: interactive ? .init(id: row.id) : nil)
                .frame(height: 253)
                .background(PhoneColor.paper.gradient)
                .overlay(alignment: .topLeading) {
                    if !row.text("material").isEmpty { PhoneTag(title: row.text("material")).padding(12).allowsHitTesting(false) }
                }
            NavigationLink { PhoneFilamentDetail(row: row) } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(row.title).font(.system(.title2, design: .rounded, weight: .semibold)).lineLimit(2)
                        if !row.text("brand").isEmpty { Text(row.text("brand")).font(.subheadline).foregroundStyle(.secondary) }
                    }
                    Spacer()
                    Image(systemName: "arrow.up.right").font(.body.weight(.medium)).padding(11)
                        .background(PhoneColor.selection, in: Circle())
                }
                .padding(14).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(PhoneColor.ink)
            .modifier(PhoneFilamentLoadMenu(filament: row))
        }
        .background(PhoneColor.panel)
        .clipShape(RoundedRectangle(cornerRadius: 25))
        .overlay(RoundedRectangle(cornerRadius: 25).strokeBorder(PhoneColor.ink.opacity(0.06)))
    }
}

struct PhoneColorWheel: View {
    let rows: [StudioRecord]
    @Binding var selected: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private let names = ["Red", "Orange", "Yellow", "Lime", "Green", "Mint", "Cyan", "Sky blue", "Blue", "Violet", "Magenta", "Pink"]

    private var groups: [Int: [StudioRecord]] { Dictionary(grouping: rows, by: hueGroup) }
    private var selection: StudioRecord? { rows.first { $0.id == selected } ?? rows.first }

    var body: some View {
        let groups = groups
        let selection = selection
        let activeHue = selection.map(hueGroup)
        VStack(spacing: 12) {
            GeometryReader { geometry in
                let diameter = min(geometry.size.width, geometry.size.height)
                let center = CGPoint(x: geometry.size.width / 2, y: geometry.size.height / 2)
                let radius = max(44, min(diameter * 0.40, diameter / 2 - 30))
                let size = max(44, min(62, radius * 0.45))
                ZStack {
                    Circle().strokeBorder(PhoneColor.ink.opacity(0.08), lineWidth: 1)
                        .frame(width: radius * 2, height: radius * 2)
                    if let selection {
                        PhoneReel(row: selection, reveal: .init(id: selection.id, from: wheelRevealPose(for: activeHue)))
                            .frame(width: diameter * 0.60, height: diameter * 0.60)
                    }
                    ForEach(names.indices, id: \.self) { index in
                        let roll = CGFloat(index) / CGFloat(names.count) * .pi * 2
                        let angle = roll - .pi / 2
                        if let group = groups[index], let first = group.first {
                            let isActive = activeHue == index
                            Button { selected = first.id } label: {
                                miniature(first, roll: Float(roll), isSelected: isActive)
                                    .frame(width: size, height: size)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .position(x: center.x + cos(angle) * radius, y: center.y + sin(angle) * radius)
                            .accessibilityLabel("\(names[index]), \(first.title), \(group.count) \(group.count == 1 ? "spool" : "spools")")
                            .accessibilityAddTraits(isActive ? .isSelected : [])
                            .accessibilityIdentifier("spool-color-sector-\(index)")
                        }
                    }
                }
            }
            .aspectRatio(1, contentMode: .fit)

            if let activeHue, activeHue >= 0, let chosen = groups[activeHue], chosen.count > 1 {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: 8) {
                        ForEach(chosen) { row in
                            Button { selected = row.id } label: {
                                Text(row.title).font(.caption.weight(.semibold))
                                    .padding(.horizontal, 12).frame(minHeight: 44)
                                    .background(selection?.id == row.id ? PhoneColor.selection : PhoneColor.paper, in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(selection?.id == row.id ? .isSelected : [])
                        }
                    }.padding(.horizontal, 12)
                }.scrollIndicators(.hidden)
            }

            if let neutrals = groups[-1] {
                ScrollView(.horizontal) {
                    LazyHStack(alignment: .top, spacing: 8) {
                        ForEach(neutrals) { row in
                            let isSelected = selection?.id == row.id
                            Button { selected = row.id } label: {
                                VStack(spacing: 3) {
                                    miniature(row, roll: 0, isSelected: isSelected)
                                        .frame(width: 50, height: 50)
                                    Text(row.title).font(.caption).lineLimit(2).multilineTextAlignment(.center)
                                }
                                .frame(width: 76)
                                .frame(minHeight: 64)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(row.title + ", neutral spool")
                            .accessibilityAddTraits(isSelected ? .isSelected : [])
                        }
                    }.padding(.horizontal, 12)
                }.scrollIndicators(.hidden)
            }
            if let selection {
                NavigationLink { PhoneFilamentDetail(row: selection) } label: {
                    PhoneFilamentRow(row: selection).padding(.horizontal, 15).padding(.bottom, 8)
                }.buttonStyle(.plain)
                    .modifier(PhoneFilamentLoadMenu(filament: selection))
            }
        }
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 24))
        .sensoryFeedback(.selection, trigger: selected)
    }

    private func miniature(_ row: StudioRecord, roll: Float, isSelected: Bool) -> some View {
        let color = PhoneColor.filament(row.text("color"))
        return ZStack {
            Circle().fill(color.opacity(0.13))
            Circle().strokeBorder(isSelected ? PhoneColor.ink : color.opacity(0.28), lineWidth: isSelected ? 2 : 1)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: isSelected)
            PhoneReel(row: row, interactive: false, thumbnailRoll: roll)
                .padding(2)
        }
        .accessibilityHidden(true)
    }

    private func wheelRevealPose(for hue: Int?) -> SIMD3<Float> {
        // Echo the selected thumbnail's orientation with a short tilt into the center.
        let roll = Float(max(0, hue ?? 0)) * 2 * .pi / Float(names.count)
        let centeredRoll = atan2(sin(roll), cos(roll))
        return [-1.22, -0.09, min(.pi / 6, max(-.pi / 6, centeredRoll))]
    }

    private func hueGroup(_ row: StudioRecord) -> Int {
        var hue: CGFloat = 0
        var saturation: CGFloat = 0
        var brightness: CGFloat = 0
        var alpha: CGFloat = 0
        UIColor(PhoneColor.filament(row.text("color"))).getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha)
        if saturation < 0.14 || brightness < 0.12 { return -1 }
        return Int((hue * CGFloat(names.count)).rounded()) % names.count
    }
}
