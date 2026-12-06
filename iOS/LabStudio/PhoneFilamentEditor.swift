import Foundation
import SwiftUI

struct PhoneFilamentEditor: View {
    @Environment(PhoneStudio.self) private var studio
    @Environment(\.dismiss) private var dismiss
    let record: StudioRecord?
    @State private var fields: StudioFields
    @State private var grams: String
    @State private var diameter: String
    @State private var color: Color
    @State private var photo: String?
    @State private var removeSavedPhoto = false
    @State private var scan: String?
    @State private var issue: String?
    @State private var saving = false

    init(record: StudioRecord? = nil, prefill: StudioFields = [:]) {
        self.record = record
        let source = record?.fields ?? prefill
        _fields = State(initialValue: source)
        _grams = State(initialValue: source["grams"]?.int.map(String.init) ?? "")
        _diameter = State(initialValue: source["diameter_mm"]?.number.map { $0.formatted(.number.grouping(.never)) } ?? "")
        _color = State(initialValue: PhoneColor.filament(source["color"]?.string ?? "#8d978a"))
    }

    private var catalogMatches: [PhoneCatalogMatch] { PhoneCatalogMaterial.matches(fields["code"]?.string ?? "", in: studio.catalog) }
    private var libraryMatches: [StudioRecord] {
        let code = PhoneCatalogMaterial.normalized(fields["code"]?.string ?? "")
        guard !code.isEmpty else { return [] }
        return studio.records("filaments").filter { $0.id != record?.id && PhoneCatalogMaterial.normalized($0.text("code")) == code }
    }
    private var packages: [StudioFields] {
        (studio.catalog["profiles"]?.array ?? []).compactMap(\.object).sorted {
            ($0["maker"]?.string ?? "", $0["name"]?.string ?? "") < ($1["maker"]?.string ?? "", $1["name"]?.string ?? "")
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Filament") {
                    TextField("Color or spool name", text: binding("name"))
                    TextField("Material", text: binding("material"), prompt: Text("PLA, PETG, TPU…"))
                    TextField("Brand", text: binding("brand"))
                    TextField("Finish", text: binding("finish"))
                    ColorPicker("Display color", selection: $color, supportsOpacity: false)
                }
                Section("Spool and inventory") {
                    Picker("Packaging", selection: binding("profile_id")) {
                        Text("Unspecified").tag("")
                        ForEach(packages.indices, id: \.self) { index in
                            let profile = packages[index]
                            if let id = profile["id"]?.string {
                                Text([profile["maker"]?.string, profile["name"]?.string].compactMap { $0 }.joined(separator: " · ")).tag(id)
                            }
                        }
                    }
                    TextField("Diameter (mm)", text: $diameter).keyboardType(.decimalPad)
                    TextField("Remaining (g)", text: $grams).keyboardType(.numberPad)
                    TextField("Storage location", text: binding("location"))
                    Toggle("Swatch printed", isOn: Binding(
                        get: { fields["swatched"]?.bool ?? false }, set: { fields["swatched"] = .bool($0) }
                    ))
                }
                Section("Label and product") {
                    PhonePhotoInput(title: "Choose label photo", photo: $photo) { code in
                        scan = code
                        if fields["code"]?.string?.isEmpty != false { fields["code"] = .string(code) }
                    }
                    if let scan, scan != fields["code"]?.string { Button("Use scanned code \(scan)") { fields["code"] = .string(scan) } }
                    if record?.flag("has_photo") == true && photo == nil && !removeSavedPhoto {
                        Button("Remove saved label photo", systemImage: "trash", role: .destructive) { removeSavedPhoto = true }
                    }
                    TextField("Barcode or product code", text: binding("code")).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("Product URL", text: binding("url")).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if !catalogMatches.isEmpty {
                        Menu("Use matching catalog item") {
                            ForEach(catalogMatches) { match in Button(match.title) { apply(match.fields) } }
                        }
                    }
                    if !libraryMatches.isEmpty {
                        Menu("Reuse saved filament details") {
                            ForEach(libraryMatches) { item in Button(item.title) { apply(item.fields) } }
                        }
                    }
                }
                Section("Notes") { TextField("Notes", text: binding("notes"), axis: .vertical).lineLimit(3...8) }
                if let issue { PhoneProblem(message: issue) }
            }
            .navigationTitle(record == nil ? "Add filament" : "Edit filament")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", action: save).disabled(saving || trimmed("name").isEmpty || trimmed("material").isEmpty)
                }
            }
        }
    }

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.string ?? "" }, set: { fields[key] = .string($0) })
    }

    private func trimmed(_ key: String) -> String { (fields[key]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }

    private func apply(_ source: StudioFields) {
        for key in ["name", "material", "brand", "finish", "profile_id", "material_id", "color", "url", "code"] {
            if let value = source[key] { fields[key] = value }
        }
        if let shade = source["color"]?.string { color = PhoneColor.filament(shade) }
        if let size = source["diameter_mm"]?.number { diameter = size.formatted(.number.grouping(.never)) }
    }

    private func save() {
        issue = nil
        do {
            var data = fields
            data["name"] = .string(trimmed("name"))
            data["material"] = .string(trimmed("material"))
            data["color"] = .string(PhoneColor.hex(color))
            if !trimmed("url").isEmpty {
                let url = URLComponents(string: trimmed("url"))
                guard ["http", "https"].contains(url?.scheme ?? ""), url?.host != nil, url?.user == nil, url?.password == nil else {
                    throw StudioAPIError.http(400, "Enter a valid product URL.")
                }
                data["url"] = .string(trimmed("url"))
            }
            let amount = grams.trimmingCharacters(in: .whitespacesAndNewlines)
            if amount.isEmpty { data["grams"] = .null }
            else if let value = Int(amount), (0...100_000).contains(value) { data["grams"] = .int(value) }
            else { throw StudioAPIError.http(400, "Enter an amount from 0 to 100,000 grams.") }
            let strand = diameter.trimmingCharacters(in: .whitespacesAndNewlines)
            if strand.isEmpty { data["diameter_mm"] = .null }
            else if let value = try? Double(strand, format: .number), (0.5...5).contains(value) { data["diameter_mm"] = .double(value) }
            else { throw StudioAPIError.http(400, "Enter a strand diameter between 0.5 and 5 mm.") }
            if data["profile_id"]?.string == "" { data["profile_id"] = .null }
            if let photo { data["photo"] = .string(photo) }
            else if removeSavedPhoto { data["photo"] = .null }
            saving = true
            Task {
                defer { saving = false }
                do { try await studio.save(collection: "filaments", record: record, fields: data); dismiss() }
                catch { issue = error.localizedDescription }
            }
        } catch { issue = error.localizedDescription }
    }
}
