import Foundation

@main struct CatalogInspectionSmoke {
    static func main() throws {
        let path = CommandLine.arguments.dropFirst().first ?? "labstudio/spool-catalog.json"
        let data = try Data(contentsOf: URL(filePath: path))
        let catalog = try JSONDecoder().decode(StudioFields.self, from: data)
        let materials = catalog["materials"]?.array?.compactMap(\.object) ?? []
        let sources = catalog["sources"]?.object ?? [:]

        func material(_ id: String) -> StudioFields {
            guard let row = materials.first(where: { $0["id"]?.string == id }) else { preconditionFailure("Missing \(id).") }
            return row
        }

        func options(in row: StudioFields) -> [StudioFields] { row["options"]?.array?.compactMap(\.object) ?? [] }
        func selected(_ row: StudioFields, _ profile: String, _ diameter: Double) -> StudioFields {
            guard let option = options(in: row).first(where: { $0["profile_id"]?.string == profile && $0["diameter_mm"]?.number == diameter })
            else { preconditionFailure("Missing \(profile) at \(diameter) mm.") }
            return option
        }
        func inspection(_ row: StudioFields, _ option: StudioFields, shade: String) -> StudioCatalogInspection {
            StudioCatalogInspection(material: row, option: option, shade: shade, references: sources)
        }
        func nozzle(_ row: StudioCatalogInspection) -> [Double] { row.printSettings?["nozzle_c"]?.array?.compactMap(\.number) ?? [] }

        let hatchbox = material("hatch-pla")
        let spool = selected(hatchbox, "hatch-printed-1000g", 1.75)
        let refill = selected(hatchbox, "hatch-refill", 1.75)
        let olderDiameter = selected(hatchbox, "hatch-printed-1000g", 3.0)
        let blackSpool = inspection(hatchbox, spool, shade: "Black")
        let blackRefill = inspection(hatchbox, refill, shade: "Black")
        let black3mm = inspection(hatchbox, olderDiameter, shade: "Black")
        precondition(nozzle(blackSpool) == [180, 220] && nozzle(blackRefill) == [200, 230])
        precondition(blackSpool.usesListingSettings && blackRefill.usesListingSettings)
        precondition(blackSpool.codes == ["3D PLA-1KG1.75-BLK", "849344024248"])
        precondition(blackRefill.codes == ["3D RS-PLA1KG-BLK", "191314047802"])
        precondition(black3mm.codes == ["3D PLA-1KG3.00-BLK", "849344024491"])
        precondition(blackSpool.sources.contains { $0.id == "black-pla-filament-1-75mm-1kg-spool" })
        precondition(!blackRefill.sources.contains { $0.id == "black-pla-filament-1-75mm-1kg-spool" })
        precondition(blackRefill.sources.contains { $0.id == "black-pla-filament-refill-1-75mm-1kg-spool" })
        precondition(blackSpool.packagePhoto?.url != blackRefill.packagePhoto?.url)
        let otherShade = inspection(hatchbox, spool, shade: "White")
        precondition(!otherShade.codes.isEmpty && !otherShade.codes.contains("849344024248"))
        precondition(!otherShade.sources.contains { $0.id == "black-pla-filament-1-75mm-1kg-spool" })
        let custom = inspection(hatchbox, spool, shade: "Custom")
        precondition(custom.codes.isEmpty && nozzle(custom) == [180, 220] && custom.colorEvidence == "Custom display color")

        let variants = options(in: hatchbox)
        let sku = StudioCatalogInspection.selection(options: variants, candidates: Array(variants.indices),
                                                   query: "3DRSPLA1KGBLK", matchesMaterial: false)
        precondition(sku?.shade == "Black" && sku.map { variants[$0.option] == refill } == true)
        let spoolOnly = variants.indices.filter { variants[$0] == spool }
        precondition(StudioCatalogInspection.selection(options: variants, candidates: spoolOnly,
                                                       query: "191314047802", matchesMaterial: true) == nil)

        let sunlu = material("sun-pla")
        guard let chartOnly = options(in: sunlu).first(where: { $0["diameter_mm"]?.number == 3 && StudioCatalogInspection.shades(in: $0).isEmpty })
        else { preconditionFailure("Missing family-chart-only spool.") }
        let chart = inspection(sunlu, chartOnly, shade: "Custom")
        precondition(chart.familyColors.contains("Olive Green") && chart.familySource != nil && chart.codes.isEmpty)
        let dual = material("esun-pla-matte-dual")
        guard let redBlue = options(in: dual).first(where: { StudioCatalogInspection.shades(in: $0).contains("Red Blue") })
        else { preconditionFailure("Missing Red Blue option.") }
        precondition(inspection(dual, redBlue, shade: "Red Blue").colorComponents == ["#F9634A", "#5F71F1"])
        let support = material("bambu-support-for-pla")
        let unverified = inspection(support, selected(support, "bambu-spool-500g-unverified-500g", 1.75), shade: "Black")
        precondition(unverified.unverifiedPackage && unverified.packagePhoto == nil)
        print("Passed real catalog variant codes, temperatures, product links, package photos, shade provenance, and family chart coverage.")
    }
}
