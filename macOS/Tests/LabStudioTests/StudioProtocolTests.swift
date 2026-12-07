import Foundation
import Testing
@testable import LabStudio

@Test func loopbackAddressConfinement() throws {
    let url = try StudioAPI.loopbackAddress(" 127.0.0.1:18765 ")
    #expect(url.host == "127.0.0.1")
    #expect(url.port == 18765)
    for untrusted in ["http://192.0.2.20:8765", "http://alice@localhost:8765",
                      "http://localhost:8765/other", "http://localhost:8765#fragment",
                      "http://localhost:8765?redirect=1", "http://localhost"] {
        #expect(throws: StudioAPIError.self) { try StudioAPI.loopbackAddress(untrusted) }
    }
}

@Test func snapshotRoundTripRetainsReferencesAndUnknownQuantities() throws {
    let data = Data("""
        {"studio_id":"test-studio","cursor":15,"collections":{
          "parts":[{"id":7,"version":3,"name":"Screw","quantity":0},{"id":8,"version":1,"quantity":null}],
          "filaments":[{"id":9,"version":2,"swatched":false}],
          "palettes":[{"id":10,"version":1,"members":[{"spool_id":9,"parts":2}]}]},
         "swatch_style":{"version":1},"stand_style":{"version":1},
         "print_history":{"9":[{"id":12,"name":"Proof"}]}}
        """.utf8)
    let decoded = try JSONDecoder().decode(StudioSnapshot.self, from: data)
    #expect(decoded.collections["parts"]?[0].fields["quantity"] == .int(0))
    #expect(decoded.collections["parts"]?[1].fields["quantity"] == .some(.null))
    #expect(decoded.collections["palettes"]?[0].fields["members"]?.array?.first?.object?["spool_id"] == .int(9))
    #expect(decoded.printHistory?["9"]?.first?.title == "Proof")
    #expect(try JSONDecoder().decode(StudioSnapshot.self, from: JSONEncoder().encode(decoded)) == decoded)
}

@Test func mutationKeepsOperationIDAndOriginalRevisionAcrossRestarts() throws {
    let mutation = StudioMutation(studioID: "test-studio", method: "PUT", collection: "filaments",
                                  recordID: 9, baseVersion: 6, body: ["name": .string("Lemon")])
    let json = try JSONEncoder().encode(mutation)
    let replay = try JSONDecoder().decode(StudioMutation.self, from: json)
    #expect(replay == mutation)
    let wire = try JSONDecoder().decode(StudioFields.self, from: json)
    #expect(wire["record_id"] == .int(9))
    #expect(wire["base_version"] == .int(6))
    #expect(wire["operation_id"] == .string(mutation.id.uuidString))
}

@Test func conflictReplayKeepsOnlyEditableBodyFields() {
    let submitted: StudioFields = [
        "id": .int(9), "version": .int(6), "revision": .int(6),
        "has_photo": .bool(true), "pending": .bool(true),
        "name": .string("Lemon"), "photo": .null
    ]
    let body = StudioMutation.content(submitted)
    #expect(body == ["name": .string("Lemon"), "photo": .null])
    #expect(StudioMutation.content(nil) == nil)
}

@Test func macSlicerSeparatesLocalHandoffFromHostLaunchRoutes() throws {
    let spool: StudioFields = ["kind": .string("reusable-spool"), "style": .string("sweep"), "filament_id": .int(3)]
    let spoolExport = try StudioLocalSlicer.Route.slicer.export(spool)
    #expect(spoolExport.resource == "exports/reusable-spool")
    #expect(spoolExport.fields == ["style": .string("sweep"), "filament_id": .int(3)])
    #expect(spoolExport.fallback == "reusable-spool.3mf")

    let design: StudioFields = ["object": .string("pawn"), "version": .int(4), "name": .string("Pawn study")]
    let designExport = try StudioLocalSlicer.Route.design.export(design)
    #expect(designExport.resource == "design/export")
    #expect(designExport.fields == design)
    #expect(designExport.fallback == "design.3mf")

    let swatch = try StudioLocalSlicer.Route.slicer.export(["version": .int(2), "filament_id": .int(3)])
    #expect(swatch.resource == "exports/swatch")
    #expect(swatch.fields == ["house_version": .int(2), "filament_id": .int(3)])
    #expect(StudioLocalSlicer.Route(rawValue: "/api/v1/design/export") == nil)
    #expect(throws: StudioAPIError.self) { try StudioLocalSlicer.Route.slicer.export(["kind": .string("design/open")]) }
}
