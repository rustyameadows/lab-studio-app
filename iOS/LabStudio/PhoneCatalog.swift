import SwiftUI

struct PhoneCatalog: View {
    @Environment(PhoneStudio.self) private var studio
    let linkFilament: ((StudioFields) -> Void)?
    @State private var query: String
    @State private var material = ""
    @State private var maker = ""
    @State private var gauge = 0.0
    @State private var package = ""
    @State private var display = "Materials"
    @State private var shuffled = 0

    init(initialQuery: String = "", linkFilament: ((StudioFields) -> Void)? = nil) {
        self.linkFilament = linkFilament
        _query = State(initialValue: initialQuery)
    }

    private struct Entry: Identifiable {
        let product: PhoneCatalogMaterial
        let option: Int
        let shade: String
        var id: String { product.id }
    }

    private var materials: [PhoneCatalogMaterial] {
        PhoneCatalogMaterial.materials(in: studio.catalog).filter { linkFilament == nil || $0.maker != "Other" }
    }
    private var matches: [Entry] {
        materials.compactMap { row in
            guard (maker.isEmpty || maker == row.maker), (material.isEmpty || material == row.material) else { return nil }
            let options = row.options
            let candidates = options.indices.filter { index in
                let option = options[index]
                return (gauge == 0 || gauge == option["diameter_mm"]?.number)
                    && (package.isEmpty || studio.profile(option["profile_id"]?.string ?? "")?["format"]?.string == package)
            }
            guard let selection = StudioCatalogInspection.selection(options: options, candidates: candidates, query: query,
                                                                    matchesMaterial: query.isEmpty || row.searchText.localizedStandardContains(query)) else { return nil }
            let shades = StudioCatalogInspection.shades(in: options[selection.option]).sorted()
            let sampled = shades.isEmpty ? "Custom" : shades[Int(shuffled.magnitude % UInt(shades.count))]
            return Entry(product: row, option: selection.option, shade: selection.shade ?? sampled)
        }
    }

    var body: some View {
        let entries = matches
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                PhoneHeading(title: "Filament catalog", detail: "\(entries.count.formatted()) materials")
                Picker("Catalog view", selection: $display) {
                    Text("Materials").tag("Materials")
                    Text("Specifications").tag("Specifications")
                }.pickerStyle(.segmented)
                HStack {
                    filters
                    Spacer()
                    Button("Shuffle colors", systemImage: "shuffle") { shuffled &+= 1 }
                        .labelStyle(.iconOnly).buttonStyle(.bordered)
                    if let file = Bundle.main.url(forResource: "spool-catalog", withExtension: "json") {
                        ShareLink(item: file) { Label("Export catalog", systemImage: "square.and.arrow.up").labelStyle(.iconOnly) }
                            .buttonStyle(.bordered)
                    }
                }
                if entries.isEmpty { ContentUnavailableView.search(text: query) }
                else {
                    LazyVStack(spacing: 9) {
                        ForEach(entries) { entry in
                            NavigationLink {
                                PhoneCatalogDetail(product: entry.product, initialOption: entry.option, initialShade: entry.shade,
                                                   linkFilament: linkFilament)
                            } label: { catalogRow(entry) }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }.padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Catalog").navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: "Material, shade or product code")
        .sensoryFeedback(.selection, trigger: shuffled)
    }

    private var filters: some View {
        Menu("Filters", systemImage: "line.3.horizontal.decrease") {
            Picker("Maker", selection: $maker) {
                Text("All makers").tag("")
                ForEach(Array(Set(materials.map(\.maker))).sorted(), id: \.self) { Text($0).tag($0) }
            }
            Picker("Material", selection: $material) {
                Text("All materials").tag("")
                ForEach(Array(Set(materials.map(\.material))).sorted(), id: \.self) { Text($0).tag($0) }
            }
            Picker("Diameter", selection: $gauge) {
                Text("All diameters").tag(0.0)
                ForEach(Array(Set(materials.flatMap { $0.options.compactMap { $0["diameter_mm"]?.number } })).sorted(), id: \.self) { diameter in
                    Text("\(diameter.formatted()) mm").tag(diameter)
                }
            }
            Picker("Packaging", selection: $package) {
                Text("All packaging").tag("")
                ForEach(Array(Set(materials.flatMap { row in
                    row.options.compactMap { studio.profile($0["profile_id"]?.string ?? "")?["format"]?.string }
                })).sorted(), id: \.self) { Text($0.capitalized).tag($0) }
            }
            Button("Clear filters") { maker = ""; material = ""; gauge = 0; package = "" }
        }.buttonStyle(.bordered)
    }

    private func catalogRow(_ entry: Entry) -> some View {
        let product = entry.product
        let shade = entry.shade
        return HStack(spacing: 13) {
            RoundedRectangle(cornerRadius: 12).fill(PhoneColor.filament(product.colors[shade]?.string ?? "#8d938c").gradient)
                .frame(width: 46, height: 46)
            VStack(alignment: .leading, spacing: 4) {
                Text(product.title).font(.headline)
                if display == "Specifications" {
                    let sizes = Array(Set(product.options.compactMap { $0["diameter_mm"]?.number })).sorted()
                    Text("\(product.maker) · \(sizes.map { $0.formatted() }.joined(separator: ", ")) mm · \(product.options.count) packages")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text(shade == "Custom" ? product.maker : "\(product.maker) · \(shade)").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
        }.padding(11).frame(minHeight: 52).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 17))
    }
}

struct PhoneCatalogMaterial: Identifiable {
    let fields: StudioFields
    var id: String { fields["id"]?.string ?? "" }
    var title: String { fields["name"]?.string ?? "Filament" }
    var maker: String { fields["maker"]?.string ?? "" }
    var material: String { fields["material"]?.string ?? "" }
    var colors: StudioFields { fields["colors"]?.object ?? [:] }
    var options: [StudioFields] { fields["options"]?.array?.compactMap(\.object) ?? [] }
    var searchText: String {
        let codes = options.flatMap { option in
            (option["codes"]?.object ?? [:]).values.flatMap { $0.array?.compactMap(\.string) ?? [] }
        }
        return ([title, maker, material] + colors.keys.sorted() + codes).joined(separator: " ")
    }

    static func materials(in catalog: StudioFields) -> [Self] {
        (catalog["materials"]?.array ?? []).compactMap { value in
            guard let fields = value.object, fields["id"]?.string != nil else { return nil }
            return Self(fields: fields)
        }
    }

    func draft(option: StudioFields, shade: String, custom: String? = nil) -> StudioFields {
        let available = option["codes"]?.object?[shade]?.array?.compactMap(\.string) ?? []
        var body: StudioFields = ["name": .string(shade == "Custom" ? "\(title) filament" : shade),
                                  "brand": .string(maker), "material": .string(material),
                                  "finish": fields["finish"] ?? .string(""),
                                  "material_id": .string(id), "color": .string(custom ?? colors[shade]?.string ?? "#7d8479")]
        body["diameter_mm"] = option["diameter_mm"]
        body["profile_id"] = option["profile_id"]
        if let code = available.first { body["code"] = .string(code) }
        return body
    }

    static func matches(_ code: String, in catalog: StudioFields) -> [PhoneCatalogMatch] {
        let key = normalized(code)
        guard !key.isEmpty else { return [] }
        return materials(in: catalog).flatMap { product in
            product.options.flatMap { option in
                (option["codes"]?.object ?? [:]).compactMap { shade, options -> PhoneCatalogMatch? in
                    guard options.array?.contains(where: { $0.string.map(normalized) == key }) == true else { return nil }
                    var draft = product.draft(option: option, shade: shade)
                    draft["code"] = .string(code)
                    return PhoneCatalogMatch(title: "\(product.maker) \(product.title) · \(shade)", fields: draft)
                }
            }
        }
    }

    static func normalized(_ value: String) -> String { StudioCatalogInspection.normalizedCode(value) }
}

struct PhoneCatalogMatch: Identifiable {
    let id = UUID()
    let title: String
    let fields: StudioFields
}

private struct PhoneCatalogDetail: View {
    @Environment(PhoneStudio.self) private var studio
    let product: PhoneCatalogMaterial
    let linkFilament: ((StudioFields) -> Void)?
    @State private var option: Int
    @State private var shade: String
    @State private var custom = PhoneColor.filament("#215c4a")
    @State private var adding = false
    @State private var linkShade = false
    @State private var linkPackage = false

    init(product: PhoneCatalogMaterial, initialOption: Int, initialShade: String, linkFilament: ((StudioFields) -> Void)?) {
        self.product = product
        self.linkFilament = linkFilament
        _option = State(initialValue: initialOption)
        _shade = State(initialValue: initialShade)
    }

    private var variant: StudioFields { product.options.indices.contains(option) ? product.options[option] : [:] }
    private var shades: [String] { StudioCatalogInspection.shades(in: variant) }
    private var selectedShade: String { shade == "Custom" || shades.contains(shade) ? shade : shades.first ?? "Custom" }
    private var draft: StudioFields {
        product.draft(option: variant, shade: selectedShade, custom: selectedShade == "Custom" ? PhoneColor.hex(custom) : nil)
    }
    private var physical: StudioFields? { studio.profile(variant["profile_id"]?.string ?? "") }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 15) {
                PhoneHeading(title: product.title, detail: product.maker)
                PhoneReel(row: StudioRecord(draft)).frame(height: 270).frame(maxWidth: .infinity)
                    .background(PhoneColor.filament(draft["color"]?.string ?? "").opacity(0.16).gradient,
                                in: RoundedRectangle(cornerRadius: 24))
                VStack(alignment: .leading, spacing: 12) {
                    Picker("Package", selection: $option) {
                        ForEach(Array(product.options.enumerated()), id: \.offset) { index, value in
                            Text(packageTitle(value)).tag(index)
                        }
                    }
                    Picker("Color", selection: $shade) {
                        ForEach(shades, id: \.self) { Text($0).tag($0) }
                        Text("Custom").tag("Custom")
                    }
                    if shade == "Custom", linkFilament == nil { ColorPicker("Custom color", selection: $custom, supportsOpacity: false) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                .padding(10).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
                if let linkFilament {
                    VStack(alignment: .leading, spacing: 10) {
                        Toggle("Use selected shade and name", isOn: $linkShade).disabled(selectedShade == "Custom")
                        Toggle("Use selected package and diameter", isOn: $linkPackage)
                    }
                    .padding(10).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
                    Button("Use for this filament", systemImage: "link") {
                        linkFilament(StudioFilamentCatalogLink.catalogUpdates(material: product.fields, option: variant,
                                                                              shade: linkShade ? selectedShade : nil, usePackage: linkPackage))
                    }
                    .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill).disabled(variant.isEmpty)
                } else {
                    Button("Use for new filament", systemImage: "plus") { adding = true }
                        .buttonStyle(.borderedProminent).tint(PhoneColor.actionFill).disabled(variant.isEmpty)
                }
                specification
            }.padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Material").navigationBarTitleDisplayMode(.inline)
        .onChange(of: option) { shade = selectedShade }
        .onChange(of: selectedShade) { if selectedShade == "Custom" { linkShade = false } }
        .sheet(isPresented: $adding) { PhoneFilamentEditor(prefill: draft) }
    }

    private var specification: some View {
        let details = StudioCatalogInspection(material: product.fields, option: variant, shade: selectedShade,
                                               references: studio.catalog["sources"]?.object ?? [:])
        return VStack(alignment: .leading, spacing: 10) {
            Text("Specifications").font(.headline)
            if let physical {
                LabeledContent("Package", value: physical["name"]?.string ?? "")
                if let grams = physical["net_g"]?.number { LabeledContent("Rated capacity", value: "\(grams.formatted()) g") }
                if physical["format"]?.string != "unspecified", physical["appearance"]?.object?["face"]?.string != "unverified" {
                    forDimensions(physical["published_mm"]?.object ?? [:], prefix: "Published")
                    forDimensions(physical["estimated_mm"]?.object ?? [:], prefix: "Estimated")
                }
                if let notes = physical["notes"]?.string, !notes.isEmpty { Text(notes).foregroundStyle(.secondary) }
            }
            if let evidence = details.colorEvidence { Text(evidence).foregroundStyle(.secondary) }
            if !details.colorComponents.isEmpty {
                LabeledContent("Listed color components", value: details.colorComponents.joined(separator: " / "))
            }
            if !details.codes.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Product codes").fontWeight(.medium)
                    Text(details.codes.joined(separator: "\n")).monospaced().textSelection(.enabled)
                }
            }
            if let settings = details.printSettings, !settings.isEmpty {
                Text(details.usesListingSettings ? "Manufacturer settings" : "Material line settings").fontWeight(.medium)
                forTemperatures(settings, key: "nozzle_c", title: "Nozzle")
                forTemperatures(settings, key: "bed_c", title: "Bed")
            }
            if let photo = details.packagePhoto {
                Link(photo.title, destination: photo.url)
                if let source = details.packageSpecification, !details.sources.contains(where: { $0.id == source.id }) {
                    Link("Manufacturer specification", destination: source.url)
                }
            } else if details.unverifiedPackage {
                Text("Reel appearance unverified. The preview shows filament only.").foregroundStyle(.secondary)
            }
            if let note = details.optionNote, !note.isEmpty { Text(note).foregroundStyle(.secondary) }
            if !details.familyColors.isEmpty {
                DisclosureGroup("Manufacturer color chart (\(details.familyColors.count))") {
                    Text(details.familyColors.joined(separator: " · ")).textSelection(.enabled)
                    if let source = details.familySource { Link(source.title, destination: source.url) }
                }
            }
            ForEach(details.sources) { source in Link(source.title, destination: source.url) }
        }
        .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).padding(13)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 17))
    }

    private func packageTitle(_ value: StudioFields) -> String {
        let name = studio.profile(value["profile_id"]?.string ?? "")?["name"]?.string ?? "Package"
        return value["diameter_mm"]?.number.map { "\($0.formatted()) mm · \(name)" } ?? name
    }
    private func forDimensions(_ values: StudioFields, prefix: String) -> some View {
        ForEach(values.keys.sorted(), id: \.self) { key in
            if let number = values[key]?.number { LabeledContent("\(prefix) \(key)", value: "\(number.formatted()) mm") }
        }
    }

    @ViewBuilder private func forTemperatures(_ values: StudioFields, key: String, title: String) -> some View {
        if let measurements = values[key]?.array?.compactMap(\.number), !measurements.isEmpty {
            LabeledContent(title, value: measurements.map { $0.formatted() }.joined(separator: "–") + " °C")
        }
    }
}
