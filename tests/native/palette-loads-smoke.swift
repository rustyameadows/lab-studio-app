@main struct PaletteLoadsSmoke {
    static func main() {
        let printer = StudioRecord(["id": .int(1), "name": .string("P2S"), "loads": .object([
            "ams1": .int(11), "ams2": .int(12), "ams3": .int(13), "ams4": .int(14), "rear": .int(11),
        ])])
        let otherPrinter = StudioRecord(["id": .int(2), "name": .string("P1S"), "loads": .object(["rear": .int(11)])])
        let reports: [String: StudioFields] = [
            "1": ["ams_matches": .object([
                "ams1": .object(["state": .string("confirmed"), "effective_id": .int(11)]),
                "ams2": .object(["state": .string("empty"), "effective_id": .null]),
                "ams3": .object(["state": .string("unresolved"), "effective_id": .null]),
                "ams4": .object(["state": .string("consistent"), "effective_id": .int(15)]),
            ])],
            "2": ["connection": .string("unpaired")],
        ]
        let loads = StudioPaletteLoad.assignments(devices: [printer, otherPrinter], reports: reports)
        precondition(loads[11]?.map(\.title) == ["P2S · AMS 1 (matched)", "P2S · rear (recorded)", "P1S · rear (recorded)"])
        precondition(loads[12] == nil && loads[13] == nil && loads[14] == nil)
        precondition(loads[15]?.map(\.title) == ["P2S · AMS 4 (recorded)"])

        let recorded = StudioPaletteLoad.assignments(devices: [printer], reports: [:])
        precondition(recorded[12]?.map(\.title) == ["P2S · AMS 2 (recorded)"])
        let observationOnly: [String: StudioFields] = ["2": ["ams_matches": .object([
            "ams1": .object(["state": .string("confirmed"), "effective_id": .int(16)]),
        ])]]
        let additional = StudioPaletteLoad.assignments(devices: [otherPrinter], reports: observationOnly)
        precondition(additional[16]?.map(\.title) == ["P1S · AMS 1 (matched)"])
        print("Passed palette printer-load resolution for confirmed, recorded, empty, unresolved, and effective IDs.")
    }
}
