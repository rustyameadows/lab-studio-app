import Foundation

@main struct ProcessPresetsSmoke {
    static func main() throws {
        let response = Data(#"{"machines":{"P1S":["0.16mm Optimal @BBL X1C","0.20mm Standard @BBL X1C","Invalid\u005cpreset"],"P2S":["0.16mm Optimal @BBL P2S","0.20mm Standard @BBL P2S"]},"plates":["Engineering Plate","Textured PEI Plate"]}"#.utf8)
        let catalog = try JSONDecoder().decode(StudioProcessPresets.self, from: response)
        let printers = [
            StudioRecord(["name": .string("Main bench"), "model": .string("P1S")]),
            StudioRecord(["name": .string("Color bench"), "model": .string("P2S")]),
            StudioRecord(["name": .string("Spare"), "model": .string("A1")]),
        ]
        precondition(StudioProcessPresets.preferredModel(scope: "  main bench ", printers: printers) == "P1S")
        precondition(StudioProcessPresets.preferredModel(scope: "p1s", printers: []) == "P1S")
        precondition(StudioProcessPresets.preferredModel(scope: "Color bench", printers: printers) == "P2S")
        precondition(StudioProcessPresets.preferredModel(scope: "Spare", printers: printers) == "P2S")
        precondition(StudioProcessPresets.preferredModel(scope: "", printers: printers) == "P2S")
        precondition(catalog.preferredProcess(for: "P1S") == "0.20mm Standard @BBL X1C")
        precondition(catalog.preferredPlate == "Textured PEI Plate")
        precondition(catalog.processes(for: "P1S").count == 2)

        let created = StudioProcessPresets.selectingModel("P2S", in: [:], saved: nil, installed: catalog)
        precondition(created["preset"]?.string == "0.20mm Standard @BBL P2S")
        precondition(StudioProcessPresets.canSave(created, saved: nil, installed: catalog))
        precondition(!StudioProcessPresets.canSave(created, saved: nil, installed: nil))

        let changed = StudioProcessPresets.selectingModel("P1S", in: created, saved: nil, installed: catalog)
        precondition(changed["preset"]?.string == "0.20mm Standard @BBL X1C")
        precondition(changed["plate"]?.string == "Textured PEI Plate")
        precondition(StudioProcessPresets.canSave(changed, saved: nil, installed: catalog))
        var stale = changed
        stale["preset"] = created["preset"]
        precondition(!StudioProcessPresets.canSave(stale, saved: nil, installed: catalog))

        let saved: StudioFields = ["machine": .string("P2S"), "preset": .string("Saved shop preset"), "plate": .string("Cool Plate")]
        precondition(StudioProcessPresets.canSave(saved, saved: saved, installed: nil))
        precondition(StudioProcessPresets.canSave(saved, saved: saved, installed: catalog))
        let offlineChange = StudioProcessPresets.selectingModel("P1S", in: saved, saved: saved, installed: nil)
        precondition(offlineChange["preset"] == nil && offlineChange["plate"] == nil)
        precondition(!StudioProcessPresets.canSave(offlineChange, saved: saved, installed: nil))
        let restored = StudioProcessPresets.selectingModel("P2S", in: offlineChange, saved: saved, installed: nil)
        precondition(restored == saved)

        let limited = StudioProcessPresets(machines: ["P1S": ["Custom installed preset"], "P2S": []], plates: ["Engineering Plate"])
        precondition(limited.preferredProcess(for: "P1S") == "Custom installed preset")
        precondition(limited.preferredProcess(for: "P2S") == nil)
        precondition(limited.preferredPlate == "Engineering Plate")
        print("Passed preset decoding, printer inference, host defaults, model changes, and offline preservation of saved profiles.")
    }
}
