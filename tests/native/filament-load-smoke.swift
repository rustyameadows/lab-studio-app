@main
struct FilamentLoadSmoke {
    static func main() {
        let printer = StudioRecord([
            "id": .int(41), "version": .int(4), "name": .string("Studio P2S"), "accessory": .string("ams-2-pro"),
            "loads": .object(["ams1": .int(11), "ams2": .int(12), "rear": .int(12)]),
        ])
        let load = StudioFilamentLoad(printer: printer, slot: "ams1", filament: 13)!
        precondition(load.occupant == 11 && load.matches(printer))
        precondition(load.fields["loads"]?.object == ["ams1": .int(13), "ams2": .int(12), "rear": .int(12)])
        precondition(StudioFilamentLoad(printer: printer, slot: "ams1", filament: 11) == nil)
        precondition(StudioFilamentLoad(printer: printer, slot: "ams5", filament: 13) == nil)

        var updated = printer
        updated.fields["version"] = .int(5)
        precondition(!load.matches(updated), "A newer version requires another slot review.")
        updated = printer
        updated.fields["loads"] = .object(["ams1": .int(14), "ams2": .int(12), "rear": .int(12)])
        precondition(!load.matches(updated), "A changed occupant invalidates the displayed choice.")
        updated = printer
        updated.fields["pending"] = .bool(true)
        precondition(!load.matches(updated) && StudioFilamentLoad(printer: updated, slot: "rear", filament: 13) == nil)
        updated = printer
        updated.fields["accessory"] = .string("")
        precondition(!load.matches(updated) && StudioFilamentLoad(printer: updated, slot: "ams1", filament: 13) == nil)

        precondition(StudioFilamentLoad.locations(for: 12, printers: [printer]) ==
                     ["Studio P2S · AMS bay 2", "Studio P2S · Rear spool"])
        precondition(StudioFilamentLoad.locations(for: 12, printers: [updated]) == ["Studio P2S · Rear spool"])
        print("Passed recorded load locations, occupant review, stale and pending protection, and preservation of other slots.")
    }
}
