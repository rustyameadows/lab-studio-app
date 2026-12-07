import AppKit
import SwiftUI

struct StudioDesignInspector: View {
    private typealias Control = StudioDesignInspectorState.Control
    private typealias InspectorSection = StudioDesignInspectorState.Section

    private enum Scope: String, CaseIterable {
        case model = "Model"
        case regions = "Regions"
        case finish = "Finish"
    }

    private enum Editor: String {
        case centerFace = "face-back"
        case surface = "design-surface-back"

        var scope: Scope { self == .centerFace ? .model : .finish }
        var title: String { self == .centerFace ? "Center Face" : "Surface Finish" }
    }

    let state: StudioDesignInspectorState
    let maxHeight: CGFloat
    let send: (String, String?) -> Void

    @Environment(\.locale) private var locale
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var scope: Scope = .model
    @State private var numberDrafts: [String: String] = [:]
    @State private var numberIssues: [String: String] = [:]
    @State private var draftGeneration: Int?
    @FocusState private var numberFocus: String?

    private var controls: [Control] { state.sections.flatMap(\.controls) }
    private var editor: Editor? { controls.lazy.compactMap { Editor(rawValue: $0.id) }.first }
    private var strongContrast: Bool { contrast == .increased }

    private var visibleSections: [InspectorSection] {
        state.sections.compactMap { section in
            let fields = if let editor {
                section.controls.filter { $0.id != editor.rawValue }
            } else {
                section.controls.filter { scopeForControl($0, in: section) == scope }
            }
            guard !fields.isEmpty else { return nil }
            let detail = section.detail.flatMap {
                $0.localizedCaseInsensitiveCompare(state.title) == .orderedSame ? nil : $0
            }
            return InspectorSection(id: section.id, title: section.title, detail: detail, controls: fields)
        }
    }

    private func scopeForControl(_ control: Control, in section: InspectorSection) -> Scope {
        if control.kind == .sector || ["band-from", "band-to"].contains(control.id) {
            return .regions
        }
        if control.kind == .readout, ["From", "To"].contains(labelAndUnit(control.label).label) {
            return .regions
        }
        if section.controls.contains(where: { $0.id == "form-width" }) { return .model }
        if section.controls.contains(where: { $0.id == "form-bands" }) { return .regions }
        return .finish
    }

    var body: some View {
        StudioInspectorLayout(maxHeight: maxHeight) {
            header
            ViewThatFits(in: .vertical) {
                inspectorContents.fixedSize(horizontal: false, vertical: true)
                ScrollView { inspectorContents }.defaultScrollAnchor(.top)
            }
            .id(editor?.rawValue ?? scope.rawValue)
            VStack(spacing: 0) {
                if !state.actions.isEmpty {
                    Rectangle()
                        .fill(.primary.opacity(strongContrast ? 0.24 : 0.10))
                        .frame(height: 1)
                        .padding(.horizontal, 17)
                    footer
                }
            }
        }
        .controlSize(.small)
        .font(.callout)
        .disabled(state.modal)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Design inspector")
        .onChange(of: editor, initial: true) { _, editor in
            if let editor { scope = editor.scope }
        }
        .onChange(of: numberFocus) { previous, _ in
            if let previous { commitNumber(previous) }
        }
        .onChange(of: state.sections) { _, sections in
            let visible = Set(sections.flatMap(\.controls).map(\.id))
            numberDrafts = numberDrafts.filter { visible.contains($0.key) }
            numberIssues = numberIssues.filter { visible.contains($0.key) }
        }
        .onChange(of: state.generation) { _, generation in
            if draftGeneration != generation {
                numberDrafts.removeAll()
                numberIssues.removeAll()
            }
        }
    }

    private var inspectorContents: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(visibleSections) { section in sectionView(section) }
        }
        .padding(.horizontal, 17)
        .padding(.top, 4)
        .padding(.bottom, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Inspector")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            if let editor {
                HStack(spacing: 8) {
                    Button("Back to \(editor.scope.rawValue)", systemImage: "chevron.backward") {
                        perform(editor.rawValue)
                    }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.bordered)
                    Text(editor.title).font(.subheadline.weight(.semibold))
                }
            } else {
                Picker("Inspector section", selection: Binding(
                    get: { scope },
                    set: { if commitNumbers() { scope = $0 } }
                )) {
                    ForEach(Scope.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .controlSize(.regular)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 17)
        .padding(.top, 16)
        .padding(.bottom, 13)
    }

    private func sectionView(_ section: InspectorSection) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            if !section.title.isEmpty || section.detail != nil {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if !section.title.isEmpty {
                        Text(section.title)
                            .font(.subheadline.weight(.semibold))
                            .accessibilityAddTraits(.isHeader)
                    }
                    if let detail = section.detail, !detail.isEmpty {
                        if !section.title.isEmpty { Spacer(minLength: 4) }
                        Text(detail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(section.title.isEmpty ? .leading : .trailing)
                    }
                }
                .padding(.horizontal, 2)
            }
            sectionControls(section.controls)
        }
    }

    private func sectionControls(_ controls: [Control]) -> some View {
        let sectors = controls.filter { $0.kind == .sector }
        return VStack(alignment: .leading, spacing: 3) {
            ForEach(controls.filter { $0.kind != .sector }) { control in
                controlView(control)
                    .frame(maxWidth: .infinity, minHeight: 27, alignment: .leading)
            }
            if !sectors.isEmpty { sectorGrid(sectors).padding(.top, 5) }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(.primary.opacity(strongContrast ? 0.10 : 0.055), in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(.primary.opacity(strongContrast ? 0.27 : 0.09)))
    }

    @ViewBuilder private func controlView(_ control: Control) -> some View {
        switch control.kind {
        case .number:
            numberRow(control)
        case .select:
            selectRow(control)
        case .button:
            Button {
                perform(control.id)
            } label: {
                if control.label.hasPrefix("← ") {
                    Label(String(control.label.dropFirst(2)), systemImage: "chevron.backward")
                } else {
                    Text(control.label)
                }
            }
            .buttonStyle(.bordered)
            .disabled(control.disabled)
        case .checkbox:
            Toggle(control.label, isOn: Binding(
                get: { control.value == "true" },
                set: { perform(control.id, $0 ? "true" : "false") }
            ))
            .toggleStyle(.checkbox)
            .disabled(control.disabled)
        case .readout:
            let parts = labelAndUnit(control.label)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(parts.label)
                Spacer(minLength: 3)
                Text(localizedNumber(control.value))
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                if let unit = parts.unit { unitLabel(unit) }
            }
            .padding(.trailing, 7)
            .accessibilityElement(children: .combine)
        case .sector:
            EmptyView()
        }
    }

    private func numberRow(_ control: Control) -> some View {
        let parts = labelAndUnit(control.label)
        let outline: Color
        if numberIssues[control.id] != nil {
            outline = Color(nsColor: .systemRed)
        } else if numberFocus == control.id {
            outline = .accentColor
        } else {
            outline = .primary.opacity(strongContrast ? 0.38 : 0.14)
        }
        return VStack(alignment: .trailing, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(parts.label)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityHidden(true)
                Spacer(minLength: 3)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    TextField(parts.label, text: Binding(
                        get: { numberDrafts[control.id] ?? localizedNumber(control.value) },
                        set: { draft in
                            draftGeneration = state.generation
                            numberDrafts[control.id] = draft
                            numberIssues.removeValue(forKey: control.id)
                        }
                    ), prompt: control.placeholder.map { Text($0) })
                    .textFieldStyle(.plain)
                    .multilineTextAlignment(.trailing)
                    .monospacedDigit()
                    .accessibilityLabel(control.label)
                    .focused($numberFocus, equals: control.id)
                    .onSubmit { commitNumber(control.id) }
                    .onExitCommand {
                        numberDrafts.removeValue(forKey: control.id)
                        numberIssues.removeValue(forKey: control.id)
                        numberFocus = nil
                    }
                    if let unit = parts.unit { unitLabel(unit).accessibilityHidden(true) }
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .frame(width: 102)
                .background(Color(nsColor: .textBackgroundColor).opacity(strongContrast ? 1 : 0.78),
                            in: RoundedRectangle(cornerRadius: 5))
                .overlay {
                    RoundedRectangle(cornerRadius: 5)
                        .strokeBorder(outline, lineWidth: numberFocus == control.id ? 1.5 : 1)
                        .allowsHitTesting(false)
                }
                .disabled(control.disabled)
            }
            if let issue = numberIssues[control.id] {
                Text(issue)
                    .font(.caption)
                    .foregroundStyle(Color(nsColor: .systemRed))
                    .multilineTextAlignment(.trailing)
            }
        }
    }

    private func selectRow(_ control: Control) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Text(control.label)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            Spacer(minLength: 3)
            HStack(spacing: 5) {
                if let color = control.color { swatch(color) }
                Picker(control.label, selection: Binding(
                    get: { control.value },
                    set: { perform(control.id, $0) }
                )) {
                    if !control.options.contains(where: { $0.id == control.value }) {
                        Text(control.placeholder ?? "Unavailable").tag(control.value)
                    }
                    ForEach(optionGroups(control.options)) { group in
                        if let title = group.title {
                            Section(title) { optionRows(group.options) }
                        } else {
                            optionRows(group.options)
                        }
                    }
                }
                .pickerStyle(.menu)
                .labelsHidden()
                .frame(minWidth: 96, maxWidth: 132, alignment: .trailing)
            }
            .disabled(control.disabled)
            .help(control.options.first(where: { $0.id == control.value })?.title ?? control.label)
        }
    }

    private struct OptionGroup: Identifiable {
        let id: Int
        let title: String?
        var options: [StudioDesignInspectorState.Choice]
    }

    private func optionGroups(_ options: [StudioDesignInspectorState.Choice]) -> [OptionGroup] {
        var groups: [OptionGroup] = []
        for option in options {
            if let last = groups.indices.last, groups[last].title == option.group {
                groups[last].options.append(option)
            } else {
                groups.append(OptionGroup(id: groups.count, title: option.group, options: [option]))
            }
        }
        return groups
    }

    private func optionRows(_ choices: [StudioDesignInspectorState.Choice]) -> some View {
        ForEach(choices) { option in Text(option.title).tag(option.id) }
    }

    private func sectorGrid(_ controls: [Control]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 5)], spacing: 5) {
            ForEach(controls) { control in
                let name = control.label.split(separator: " ").last.map(String.init) ?? control.label
                if control.selected {
                    sectorButton(control, text: name).buttonStyle(.borderedProminent)
                } else {
                    sectorButton(control, text: name).buttonStyle(.bordered)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Sectors")
    }

    private func sectorButton(_ control: Control, text: String) -> some View {
        Button { perform(control.id) } label: {
            HStack(spacing: 4) {
                if let color = control.color { swatch(color) }
                Text(text).monospacedDigit()
            }
            .frame(maxWidth: .infinity)
        }
        .accessibilityLabel(control.label)
        .accessibilityAddTraits(control.selected ? .isSelected : [])
        .disabled(control.disabled)
        .help(control.label)
    }

    private func swatch(_ hex: String) -> some View {
        RoundedRectangle(cornerRadius: 3)
            .fill(Color(studioHex: hex))
            .overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(.primary.opacity(0.20), lineWidth: 1))
            .frame(width: 11, height: 11)
            .accessibilityHidden(true)
    }

    private func unitLabel(_ unit: String) -> some View {
        Text(unit)
            .font(.caption)
            .foregroundStyle(.secondary)
            .frame(minWidth: 16, alignment: .trailing)
    }

    private var footer: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { footerButtons }
            VStack(alignment: .trailing, spacing: 7) { footerButtons }
        }
        .controlSize(.regular)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.horizontal, 17)
        .padding(.vertical, 13)
    }

    @ViewBuilder private var footerButtons: some View {
        ForEach(state.actions) { action in
            if action.id == "design-export" {
                Button(action.label, systemImage: "square.and.arrow.up") { perform(action.id) }
                    .buttonStyle(.borderedProminent)
                    .disabled(action.disabled)
            } else {
                Button(action.label) { perform(action.id) }
                    .buttonStyle(.bordered)
                    .disabled(action.disabled)
            }
        }
    }

    private func labelAndUnit(_ raw: String) -> (label: String, unit: String?) {
        let parts = raw.components(separatedBy: " · ")
        guard parts.count == 2, ["mm", "°", "%", "layers"].contains(parts[1]) else { return (raw, nil) }
        return (parts[0], parts[1])
    }

    private func localizedNumber(_ raw: String) -> String {
        raw.replacingOccurrences(of: ".", with: locale.decimalSeparator ?? ".")
    }

    private func perform(_ id: String, _ value: String? = nil) {
        if commitNumbers() { send(id, value) }
    }

    private func commitNumbers() -> Bool {
        for control in controls where numberDrafts[control.id] != nil {
            guard commitNumber(control.id) else {
                numberFocus = control.id
                return false
            }
        }
        return true
    }

    @discardableResult
    private func commitNumber(_ id: String) -> Bool {
        guard draftGeneration == state.generation, let draft = numberDrafts[id],
              let control = controls.first(where: { $0.id == id }),
              !control.disabled else { return true }
        let canonical = draft.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: locale.decimalSeparator ?? ".", with: ".")
        if canonical == control.value {
            numberDrafts.removeValue(forKey: id)
            numberIssues.removeValue(forKey: id)
            return true
        }
        guard let number = Double(canonical), number.isFinite else {
            numberIssues[id] = "Enter a number."
            return false
        }
        if let minimum = control.minimum, number < minimum {
            numberIssues[id] = "Use \(minimum.formatted(.number)) or more."
            return false
        }
        if let maximum = control.maximum, number > maximum {
            numberIssues[id] = "Use \(maximum.formatted(.number)) or less."
            return false
        }
        if let step = control.step, step.isFinite, step > 0 {
            let increments = (number - (control.minimum ?? 0)) / step
            if abs(increments - increments.rounded()) > 1e-6 {
                numberIssues[id] = "Use increments of \(step.formatted(.number))."
                return false
            }
        }
        numberDrafts.removeValue(forKey: id)
        numberIssues.removeValue(forKey: id)
        if number != Double(control.value) { send(id, String(number)) }
        return true
    }
}

private struct StudioInspectorLayout: Layout {
    let maxHeight: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 326
        let natural = ProposedViewSize(width: width, height: nil)
        let height = subviews.reduce(CGFloat.zero) { $0 + $1.sizeThatFits(natural).height }
        return CGSize(width: width, height: min(height, maxHeight, proposal.height ?? maxHeight))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let natural = ProposedViewSize(width: bounds.width, height: nil)
        let headerHeight = subviews[0].sizeThatFits(natural).height
        let footerHeight = subviews[2].sizeThatFits(natural).height
        let bodyHeight = max(0, bounds.height - headerHeight - footerHeight)
        let heights = [headerHeight, bodyHeight, footerHeight]
        var top = bounds.minY
        for (view, height) in zip(subviews, heights) {
            view.place(at: CGPoint(x: bounds.minX, y: top), anchor: .topLeading,
                       proposal: ProposedViewSize(width: bounds.width, height: height))
            top += height
        }
    }
}
