import SwiftUI

struct PhoneStart: View {
    let openDesign: () -> Void
    let openMaterials: () -> Void
    let openPatterns: () -> Void
    let showConnections: () -> Void
    let openObjects: () -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                design
                workspaces
                shortcuts
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 24)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Lab Studio")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Connections", systemImage: "link", action: showConnections)
                    .labelStyle(.iconOnly)
            }
        }
    }

    private var design: some View {
        Button(action: openDesign) {
            HStack(spacing: 12) {
                Text("Design")
                    .font(.system(.largeTitle, design: .rounded, weight: .bold))
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutPriority(1)
                Spacer(minLength: 0)
                if !typeSize.isAccessibilitySize {
                    Image(systemName: "cube.transparent")
                        .font(.system(size: 56, weight: .light))
                        .foregroundStyle(PhoneColor.accent)
                        .accessibilityHidden(true)
                }
                Image(systemName: "arrow.forward.circle.fill")
                    .font(.title2)
                    .foregroundStyle(PhoneColor.accent)
                    .accessibilityHidden(true)
            }
            .padding(20)
            .frame(minHeight: 116)
            .background(PhoneColor.selection, in: RoundedRectangle(cornerRadius: 24))
            .contentShape(RoundedRectangle(cornerRadius: 24))
        }
        .buttonStyle(.plain)
        .foregroundStyle(PhoneColor.ink)
        .accessibilityIdentifier("home-design")
    }

    @ViewBuilder
    private var workspaces: some View {
        if typeSize.isAccessibilitySize {
            VStack(spacing: 12) { workspaceActions }
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { workspaceActions }
                VStack(spacing: 12) { workspaceActions }
            }
        }
    }

    @ViewBuilder
    private var workspaceActions: some View {
        workspace("Materials", symbol: "circle.hexagongrid", action: openMaterials)
        workspace("Patterns", symbol: "square.grid.3x3", action: openPatterns)
    }

    private func workspace(_ title: LocalizedStringKey, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 8) {
                Image(systemName: symbol)
                    .font(.title2)
                    .foregroundStyle(PhoneColor.accent)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.headline)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: 84, alignment: .leading)
            .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 17))
            .contentShape(RoundedRectangle(cornerRadius: 17))
        }
        .buttonStyle(.plain)
        .foregroundStyle(PhoneColor.ink)
    }

    private var shortcuts: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Shortcuts")
                .font(.headline)
                .foregroundStyle(PhoneColor.ink)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 6) {
                Button(action: openObjects) {
                    shortcut("Object Library", symbol: "square.stack.3d.up")
                }
                .buttonStyle(.plain)
                shortcutLink("Palettes", symbol: "swatchpalette", destination: .palettes)
                shortcutLink("Swatch Bench", symbol: "rectangle.on.rectangle", destination: .bench)
                shortcutLink("Devices", symbol: "printer", destination: .devices)
                shortcutLink("Studio tools", symbol: "wrench.and.screwdriver", destination: .tools)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func shortcutLink(_ title: LocalizedStringKey, symbol: String, destination: PhoneHomeDestination) -> some View {
        NavigationLink(value: destination) {
            shortcut(title, symbol: symbol)
        }
        .buttonStyle(.plain)
    }

    private func shortcut(_ title: LocalizedStringKey, symbol: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .foregroundStyle(PhoneColor.accent)
                .frame(minWidth: 23)
                .accessibilityHidden(true)
            Text(title)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Image(systemName: "chevron.forward")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(PhoneColor.muted)
                .accessibilityHidden(true)
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(PhoneColor.ink)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: 46)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 12))
        .contentShape(RoundedRectangle(cornerRadius: 12))
    }
}
