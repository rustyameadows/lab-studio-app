nonisolated enum PhonePrinterSlot {
    static func names(for printer: StudioRecord) -> [String] {
        printer.text("accessory") == "ams-2-pro" ? ["ams1", "ams2", "ams3", "ams4", "rear"] : ["rear"]
    }

    static func title(_ key: String) -> String {
        key == "rear" ? "Rear spool" : "AMS bay " + String(key.dropFirst(3))
    }

    static func occupant(on printer: StudioRecord, in slot: String) -> Int? {
        printer.fields["loads"]?.object?[slot]?.int
    }
}

nonisolated struct StudioFilamentLoad: Equatable, Sendable {
    let printer: StudioRecord
    let slot: String
    let filament: Int

    init?(printer: StudioRecord, slot: String, filament: Int) {
        guard printer.recordID != nil, printer.version != nil, !printer.flag("pending"), filament > 0,
              PhonePrinterSlot.names(for: printer).contains(slot),
              PhonePrinterSlot.occupant(on: printer, in: slot) != filament else { return nil }
        self.printer = printer
        self.slot = slot
        self.filament = filament
    }

    var occupant: Int? { PhonePrinterSlot.occupant(on: printer, in: slot) }

    func matches(_ current: StudioRecord) -> Bool {
        printer.recordID == current.recordID && printer.version == current.version && !current.flag("pending")
            && PhonePrinterSlot.names(for: current).contains(slot)
            && PhonePrinterSlot.occupant(on: current, in: slot) == occupant
    }

    var fields: StudioFields {
        var fields = printer.fields
        var loads = fields["loads"]?.object ?? [:]
        loads[slot] = .int(filament)
        fields["loads"] = .object(loads)
        return fields
    }

    static func locations(for filament: Int, printers: [StudioRecord]) -> [String] {
        printers.flatMap { printer in
            PhonePrinterSlot.names(for: printer).compactMap { slot in
                guard PhonePrinterSlot.occupant(on: printer, in: slot) == filament else { return nil }
                return printer.title + " · " + PhonePrinterSlot.title(slot)
            }
        }
    }
}
