import AppKit
import SwiftUI

struct StudioDesignHover: ViewModifier {
    let radius: CGFloat

    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .overlay {
                if hovering && isEnabled {
                    RoundedRectangle(cornerRadius: radius)
                        .fill(.primary.opacity(contrast == .increased ? 0.19 : 0.11))
                        .allowsHitTesting(false)
                }
            }
            .onHover { hovering = $0 }
    }
}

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
    let filamentColors: [String: String]
    let adjustContinuously: (String, String) -> Void
    let send: (String, String?) -> Void

    @Environment(\.locale) private var locale
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var scope: Scope = .model
    @State private var numberDrafts: [String: String] = [:]
    @State private var numberIssues: [String: String] = [:]
    @State private var draftGeneration: Int?
    @State private var sliderEdit: (id: String, value: Double)?
    @FocusState private var numberFocus: String?

    private var controls: [Control] { state.sections.flatMap(\.controls) }
    private var editor: Editor? { controls.lazy.compactMap { Editor(rawValue: $0.id) }.first }
    private var strongContrast: Bool { contrast == .increased }
    private var hasNamedParts: Bool {
        controls.contains { $0.id == "design-part" || $0.kind == .part }
    }

    private var visibleSections: [InspectorSection] {
        let sections: [InspectorSection] = state.sections.compactMap { section in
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
        guard editor == nil, scope == .finish,
              let finish = sections.first(where: { section in
                  section.controls.contains { $0.id == "region-filament" }
              }) else { return sections }
        let selection = controls.filter { ["design-band", "design-part"].contains($0.id) }
            + controls.filter { $0.id == "design-repeat" || $0.kind == .sector || $0.kind == .part }
        let target = [finish.detail, finish.title].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        let title = hasNamedParts ? "Editing part" : "Editing region"
        return [InspectorSection(id: "finish-target", title: title, detail: target, controls: selection)]
            + sections.map { section in
                section.id == finish.id
                    ? InspectorSection(id: section.id, title: "Materials & finish", detail: nil, controls: section.controls)
                    : section
            }
    }

    private func scopeForControl(_ control: Control, in section: InspectorSection) -> Scope {
        if control.kind == .sector || control.kind == .part || ["design-part", "band-from", "band-to"].contains(control.id) {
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
            sliderEdit = nil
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
                    .modifier(StudioDesignHover(radius: 6))
                    Text(editor.title).font(.subheadline.weight(.semibold))
                }
            } else {
                Picker("Inspector section", selection: Binding(
                    get: { scope },
                    set: { if commitNumbers() { scope = $0 } }
                )) {
                    ForEach(Scope.allCases, id: \.self) { scope in
                        Text(scope == .regions && hasNamedParts ? "Parts" : scope.rawValue).tag(scope)
                    }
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
        let regions = controls.filter { $0.kind == .sector || $0.kind == .part }
        return VStack(alignment: .leading, spacing: 3) {
            ForEach(controls.filter { $0.kind != .sector && $0.kind != .part }) { control in
                controlView(control)
                    .frame(maxWidth: .infinity, minHeight: 27, alignment: .leading)
            }
            if !regions.isEmpty { regionGrid(regions).padding(.top, 5) }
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
            VStack(alignment: .leading, spacing: 4) {
                selectRow(control)
                if control.id == "region-filament", control.disabled {
                    Text("Edit the Ink colors below, or choose Solid filament under Print pattern to use one spool.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 3)
                }
            }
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
            .modifier(StudioDesignHover(radius: 6))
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
        case .sector, .part:
            EmptyView()
        }
    }

    private func numberRow(_ control: Control) -> some View {
        let parts = labelAndUnit(control.label)
        let issue = numberIssues[control.id] ?? (numberDrafts[control.id] == nil ? control.validationMessage : nil)
        let outline: Color
        if issue != nil {
            outline = Color(nsColor: .systemRed)
        } else if numberFocus == control.id {
            outline = .accentColor.opacity(strongContrast ? 1 : 0.72)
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
                        .strokeBorder(outline, lineWidth: strongContrast && numberFocus == control.id ? 1.5 : 1)
                        .allowsHitTesting(false)
                }
                .disabled(control.disabled)
            }
            if let min = control.minimum, let max = control.maximum, let step = control.sliderStep,
               min < max, step > 0 {
                surfaceSlider(control, range: min...max, step: step)
            }
            if let issue {
                Text(issue)
                    .font(.caption)
                    .foregroundStyle(Color(nsColor: .systemRed))
                    .multilineTextAlignment(.trailing)
            }
        }
    }

    private func surfaceSlider(_ control: Control, range: ClosedRange<Double>, step: Double) -> some View {
        let current = Double(control.value) ?? range.lowerBound
        let displayed = sliderEdit?.id == control.id ? sliderEdit?.value ?? current : current
        return Slider(value: Binding(
            get: { min(range.upperBound, max(range.lowerBound, displayed)) },
            set: { value in
                if sliderEdit?.id == control.id {
                    sliderEdit = (control.id, value)
                    adjustContinuously(control.id, String(format: "%.8g", value))
                } else {
                    perform(control.id, String(format: "%.8g", value))
                }
            }
        ), in: range, step: step, onEditingChanged: { active in
            if active {
                numberFocus = nil
                sliderEdit = (control.id, displayed)
            } else if let edit = sliderEdit, edit.id == control.id {
                sliderEdit = nil
                send(control.id, String(format: "%.8g", edit.value))
            }
        })
        .controlSize(.small)
        .accessibilityLabel("\(control.label) slider")
        .disabled(control.disabled)
        .padding(.bottom, 4)
    }

    private func selectRow(_ control: Control) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Text(control.label)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(true)
            Spacer(minLength: 3)
            StudioInspectorChoiceButton(control: control, filamentColors: filamentColors,
                                        prepare: commitNumbers) { value in
                perform(control.id, value)
            }
        }
    }

    private func regionGrid(_ controls: [Control]) -> some View {
        let parts = controls.first?.kind == .part
        let column = GridItem(parts ? .flexible() : .adaptive(minimum: 44), spacing: 5)
        return LazyVGrid(columns: [column], spacing: 5) {
            ForEach(controls) { control in
                let name = parts ? control.label : control.label.split(separator: " ").last.map(String.init) ?? control.label
                Group {
                    if control.selected {
                        regionButton(control, text: name).buttonStyle(.borderedProminent)
                    } else {
                        regionButton(control, text: name).buttonStyle(.bordered)
                    }
                }
                .modifier(StudioDesignHover(radius: 6))
                .disabled(control.disabled)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(parts ? "Parts" : "Sectors")
    }

    private func regionButton(_ control: Control, text: String) -> some View {
        Button { perform(control.id) } label: {
            HStack(spacing: 4) {
                if let color = control.color { StudioInspectorColorChip(hex: color, selected: false, size: 12) }
                Text(text).monospacedDigit().lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: control.kind == .part ? .leading : .center)
        }
        .accessibilityLabel(control.label)
        .accessibilityAddTraits(control.selected ? .isSelected : [])
        .help(control.label)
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
                    .modifier(StudioDesignHover(radius: 6))
                    .disabled(action.disabled)
            } else {
                Button(action.label) { perform(action.id) }
                    .buttonStyle(.bordered)
                    .modifier(StudioDesignHover(radius: 6))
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

private struct StudioInspectorChoiceButton: View {
    typealias Control = StudioDesignInspectorState.Control
    typealias Choice = StudioDesignInspectorState.Choice

    let control: Control
    let filamentColors: [String: String]
    let prepare: () -> Bool
    let choose: (String) -> Void

    @Environment(\.colorSchemeContrast) private var contrast
    @State private var showingOptions = false

    private var usesFilamentColors: Bool {
        control.id.contains("filament") || control.id.hasPrefix("ink-") || control.id.hasPrefix("design-ink-")
    }

    private var currentChoice: Choice? { control.options.first { $0.id == control.value } }
    private var currentTitle: String {
        currentChoice?.title ?? control.placeholder ?? "Choose…"
    }

    private var compactTitle: String {
        guard usesFilamentColors else { return currentTitle }
        return currentTitle.components(separatedBy: " · ").first ?? currentTitle
    }

    private var showsColors: Bool {
        usesFilamentColors || control.color != nil || control.options.contains { !($0.colors ?? []).isEmpty }
    }

    private func colors(for option: Choice?) -> [String] {
        let supplied = StudioInspectorColorChip.validHexes(option?.colors ?? [])
        if !supplied.isEmpty { return supplied }
        let id = option?.id ?? control.value
        let filament = usesFilamentColors ? filamentColors[id] : nil
        let inherited = id == control.value ? control.color : nil
        let fallback = StudioInspectorColorChip.validHexes([filament, inherited].compactMap { $0 }).first
        return fallback.map { [$0] } ?? []
    }

    var body: some View {
        Button {
            if prepare() { showingOptions.toggle() }
        } label: {
            HStack(spacing: 6) {
                if showsColors {
                    StudioInspectorColorChip(hexes: colors(for: currentChoice), selected: false, size: 14)
                }
                Text(compactTitle)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 8, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 7)
            .frame(width: 148, height: 25)
            .background(Color(nsColor: .textBackgroundColor).opacity(0.80), in: RoundedRectangle(cornerRadius: 6))
            .overlay {
                RoundedRectangle(cornerRadius: 6)
                    .fill(.primary.opacity(showingOptions ? 0.10 : 0))
                    .strokeBorder(.primary.opacity(contrast == .increased ? 0.38 : 0.16))
                    .allowsHitTesting(false)
            }
            .contentShape(RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .modifier(StudioDesignHover(radius: 6))
        .disabled(control.disabled || control.options.isEmpty)
        .accessibilityLabel(control.label)
        .accessibilityValue(currentTitle)
        .help(currentTitle)
        .popover(isPresented: $showingOptions, arrowEdge: .trailing) {
            StudioInspectorChoices(label: control.label, options: control.options, selected: control.value,
                                   showsColors: showsColors, colors: { colors(for: $0) }, close: { showingOptions = false }) { id in
                showingOptions = false
                if id != control.value { choose(id) }
            }
        }
    }
}

private struct StudioInspectorChoices: View {
    typealias Choice = StudioDesignInspectorState.Choice

    private enum Focus: Hashable { case search, choices }

    let label: String
    let options: [Choice]
    let selected: String
    let showsColors: Bool
    let colors: (Choice) -> [String]
    let close: () -> Void
    let choose: (String) -> Void

    @State private var query = ""
    @State private var highlighted: String?
    @State private var hovered: String?
    @FocusState private var focus: Focus?
    @Environment(\.colorSchemeContrast) private var contrast

    private var searchable: Bool { options.count > 10 }
    private var matches: [Choice] {
        let words = query.split(whereSeparator: \.isWhitespace)
        return options.filter { option in
            words.allSatisfy { word in
                option.title.localizedStandardContains(String(word))
                    || option.group?.localizedStandardContains(String(word)) == true
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(label)
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            if searchable {
                HStack(spacing: 7) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                        .accessibilityHidden(true)
                    TextField("Search options", text: $query)
                        .textFieldStyle(.plain)
                        .focused($focus, equals: .search)
                        .onKeyPress(.downArrow) { enterChoices() }
                        .onSubmit { confirmHighlighted() }
                    if !query.isEmpty {
                        Button("Clear Search", systemImage: "xmark.circle.fill") { query = "" }
                            .labelStyle(.iconOnly)
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(.primary.opacity(contrast == .increased ? 0.12 : 0.065), in: RoundedRectangle(cornerRadius: 7))
            }
            if matches.isEmpty {
                Text("No matching options")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, minHeight: 38)
            } else {
                choiceList
            }
        }
        .padding(12)
        .frame(width: 276)
        .onAppear {
            highlighted = options.contains(where: { $0.id == selected }) ? selected : options.first?.id
            focus = searchable ? .search : .choices
        }
        .onChange(of: query) {
            highlighted = matches.contains(where: { $0.id == selected }) ? selected : matches.first?.id
        }
        .onExitCommand(perform: close)
    }

    private var choiceList: some View {
        let items = matches
        let paletteColumn = options.contains { ($0.colors?.count ?? 0) > 1 }
        let groupHeadings = items.indices.filter { showsGroup(at: $0, in: items) }.count
        let height = min(CGFloat(284), CGFloat(items.count * 32 + groupHeadings * 24 + 4))
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, option in
                        if showsGroup(at: index, in: items), let group = option.group {
                            Text(group)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 8)
                                .padding(.top, 6)
                                .accessibilityAddTraits(.isHeader)
                        }
                        optionRow(option, paletteColumn: paletteColumn)
                            .id(option.id)
                    }
                }
                .padding(.vertical, 2)
            }
            .frame(height: height)
            .focusable()
            .focused($focus, equals: .choices)
            .focusEffectDisabled()
            .onKeyPress(.upArrow) { move(-1) }
            .onKeyPress(.downArrow) { move(1) }
            .onKeyPress(.return) { confirmHighlighted(); return .handled }
            .onChange(of: highlighted, initial: true) { _, id in
                if let id { proxy.scrollTo(id) }
            }
        }
    }

    private func showsGroup(at index: Int, in choices: [Choice]) -> Bool {
        choices[index].group != nil && (index == 0 || choices[index - 1].group != choices[index].group)
    }

    private func optionRow(_ option: Choice, paletteColumn: Bool) -> some View {
        let current = selected == option.id
        let keyboard = focus == .choices && highlighted == option.id
        return Button { choose(option.id) } label: {
            HStack(spacing: 8) {
                if showsColors {
                    StudioInspectorColorChip(hexes: colors(option), selected: current, size: 18)
                        .frame(width: paletteColumn ? 29 : 18, alignment: .leading)
                }
                Text(option.title)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 3)
                if current {
                    Image(systemName: "checkmark")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Color.accentColor)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, minHeight: 30, alignment: .leading)
            .background {
                if current || keyboard || hovered == option.id {
                    RoundedRectangle(cornerRadius: 7)
                        .fill(keyboard || current ? Color.accentColor.opacity(0.13) : .primary.opacity(0.08))
                }
            }
            .overlay {
                if keyboard {
                    RoundedRectangle(cornerRadius: 7)
                        .strokeBorder(Color.accentColor.opacity(contrast == .increased ? 1 : 0.6), lineWidth: 1)
                        .allowsHitTesting(false)
                }
            }
            .contentShape(RoundedRectangle(cornerRadius: 7))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(current ? .isSelected : [])
        .onHover { inside in
            if inside { hovered = option.id }
            else if hovered == option.id { hovered = nil }
        }
    }

    private func enterChoices() -> KeyPress.Result {
        guard !matches.isEmpty else { return .ignored }
        focus = .choices
        return .handled
    }

    private func move(_ offset: Int) -> KeyPress.Result {
        let items = matches
        guard !items.isEmpty else { return .ignored }
        let index = highlighted.flatMap { id in items.firstIndex { $0.id == id } } ?? 0
        highlighted = items[min(items.count - 1, max(0, index + offset))].id
        return .handled
    }

    private func confirmHighlighted() {
        if let highlighted, matches.contains(where: { $0.id == highlighted }) { choose(highlighted) }
    }
}

private struct StudioInspectorColorChip: View {
    let hexes: [String]
    let selected: Bool
    let size: CGFloat
    @Environment(\.colorSchemeContrast) private var contrast

    init(hex: String?, selected: Bool, size: CGFloat) {
        self.init(hexes: hex.map { [$0] } ?? [], selected: selected, size: size)
    }

    init(hexes: [String], selected: Bool, size: CGFloat) {
        self.hexes = hexes
        self.selected = selected
        self.size = size
    }

    static func validHexes(_ values: [String]) -> [String] {
        values.compactMap { value in
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            let digits = trimmed.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
            guard [3, 6].contains(digits.count), UInt32(digits, radix: 16) != nil else { return nil }
            return (digits.count == 3 ? digits.map { "\($0)\($0)" }.joined() : digits).uppercased()
        }
    }

    private var preview: [String] {
        let colors = Self.validHexes(hexes)
        guard let first = colors.first else { return [] }
        if colors.allSatisfy({ $0 == first }) { return [first] }
        let limit = 6
        guard colors.count > limit else { return colors }
        return (0..<limit).map { colors[$0 * (colors.count - 1) / (limit - 1)] }
    }

    var body: some View {
        let colors = preview
        let shape = Capsule()
        let outline = contrast == .increased ? 0.45 : colors.isEmpty ? 0.28 : 0.18
        HStack(spacing: 0) {
            ForEach(Array(colors.enumerated()), id: \.offset) { _, hex in
                Rectangle().fill(Color(studioHex: hex))
            }
        }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(shape)
            .overlay { shape.strokeBorder(.primary.opacity(outline), lineWidth: 1) }
            .padding(selected ? 3 : 1)
            .overlay {
                if selected { shape.strokeBorder(Color.accentColor, lineWidth: 1.5) }
            }
            .frame(width: colors.count > 1 ? size * 1.6 : size, height: size)
            .accessibilityHidden(true)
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
