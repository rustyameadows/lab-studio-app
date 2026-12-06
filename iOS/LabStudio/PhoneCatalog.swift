import SwiftUI

struct PhoneCatalog: View {
    @Environment(PhoneStudio.self) private var studio
    @State private var query = ""
    @State private var material = ""
    @State private var maker = ""
    @State private var gauge = 0.0
    @State private var package = ""
    @State private var display = "Materials"
    @State private var shuffled = 0

    private var materials: [PhoneCatalogMaterial] { PhoneCatalogMaterial.materials(in: studio.catalog) }
    private var matches: [PhoneCatalogMaterial] {
        materials.filter { row in
            (maker.isEmpty || maker == row.maker) && (material.isEmpty || material == row.material)
            && row.options.contains { option in
                (gauge == 0 || gauge == option["diameter_mm"]?.number)
                && (package.isEmpty || studio.profile(option["profile_id"]?.string ?? "")?["format"]?.string == package)
            }
            && (query.isEmpty || row.searchText.localizedStandardContains(query))
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                PhoneHeading(title: "Filament catalog", detail: "\(matches.count.formatted()) materials")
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
                if matches.isEmpty { ContentUnavailableView.search(text: query) }
                else {
                    LazyVStack(spacing: 9) {
                        ForEach(matches) { product in
                            NavigationLink {
                                PhoneCatalogDetail(product: product, initialGauge: gauge, initialPackage: package)
                            } label: { catalogRow(product) }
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

    private func catalogRow(_ product: PhoneCatalogMaterial) -> some View {
        let shades = product.colors.keys.sorted()
        let shade = shades.isEmpty ? "" : shades[Int(shuffled.magnitude % UInt(shades.count))]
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
                    Text(shade.isEmpty ? product.maker : "\(product.maker) · \(shade)").font(.caption).foregroundStyle(.secondary)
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

    static func normalized(_ value: String) -> String { value.lowercased().filter { $0.isLetter || $0.isNumber } }
}

struct PhoneCatalogMatch: Identifiable {
    let id = UUID()
    let title: String
    let fields: StudioFields
}

private struct PhoneCatalogDetail: View {
    @Environment(PhoneStudio.self) private var studio
    let product: PhoneCatalogMaterial
    let initialGauge: Double
    let initialPackage: String
    @State private var option = 0
    @State private var shade = ""
    @State private var custom = PhoneColor.accent
    @State private var adding = false

    private var variant: StudioFields { product.options.indices.contains(option) ? product.options[option] : [:] }
    private var shades: [String] { variant["colors"]?.array?.compactMap(\.string) ?? [] }
    private var draft: StudioFields { product.draft(option: variant, shade: shade, custom: shade == "Custom" ? PhoneColor.hex(custom) : nil) }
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
                    if shade == "Custom" { ColorPicker("Custom color", selection: $custom, supportsOpacity: false) }
                }.frame(maxWidth: .infinity, alignment: .leading)
                .padding(10).background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 16))
                Button("Use for new filament", systemImage: "plus") { adding = true }
                    .buttonStyle(.borderedProminent).disabled(variant.isEmpty)
                specification
            }.padding(18)
        }
        .background(PhoneColor.paper.ignoresSafeArea())
        .navigationTitle("Material").navigationBarTitleDisplayMode(.inline)
        .onAppear {
            option = product.options.firstIndex { value in
                (initialGauge == 0 || value["diameter_mm"]?.number == initialGauge) &&
                (initialPackage.isEmpty || studio.profile(value["profile_id"]?.string ?? "")?["format"]?.string == initialPackage)
            } ?? 0
            resetShade()
        }
        .onChange(of: option) { resetShade() }
        .sheet(isPresented: $adding) { PhoneFilamentEditor(prefill: draft) }
    }

    private var specification: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Specifications").font(.headline)
            if let physical {
                LabeledContent("Package", value: physical["name"]?.string ?? "")
                if let grams = physical["net_g"]?.number { LabeledContent("Rated capacity", value: "\(grams.formatted()) g") }
                forDimensions(physical["published_mm"]?.object ?? [:], prefix: "Published")
                forDimensions(physical["estimated_mm"]?.object ?? [:], prefix: "Estimated")
                if let notes = physical["notes"]?.string, !notes.isEmpty { Text(notes).foregroundStyle(.secondary) }
            }
            if let settings = product.fields["print_settings"]?.object {
                forTemperatures(settings, key: "nozzle_c", title: "Nozzle")
                forTemperatures(settings, key: "bed_c", title: "Bed")
            }
            let ids = product.fields["sources"]?.array?.compactMap(\.string) ?? []
            let chart = studio.catalog["sources"]?.object ?? [:]
            ForEach(ids, id: \.self) { id in
                if let item = chart[id]?.object,
                   let text = item["url"]?.string, let url = URL(string: text), url.scheme == "https" {
                    Link(item["title"]?.string ?? "Manufacturer source", destination: url)
                }
            }
        }
        .font(.subheadline).frame(maxWidth: .infinity, alignment: .leading).padding(13)
        .background(PhoneColor.panel, in: RoundedRectangle(cornerRadius: 17))
    }

    private func packageTitle(_ value: StudioFields) -> String {
        let name = studio.profile(value["profile_id"]?.string ?? "")?["name"]?.string ?? "Package"
        return value["diameter_mm"]?.number.map { "\($0.formatted()) mm · \(name)" } ?? name
    }
    private func resetShade() { if !shades.contains(shade) { shade = shades.first ?? "Custom" } }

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
