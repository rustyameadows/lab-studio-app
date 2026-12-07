import Foundation

nonisolated struct StudioProcessPresets: Decodable, Sendable {
    static let printerModels = ["P1S", "P2S"]
    static let defaultModel = "P2S"

    let machines: [String: [String]]
    let plates: [String]
    let projectExport: Bool?

    enum CodingKeys: String, CodingKey {
        case machines, plates
        case projectExport = "project_export"
    }

    init(machines: [String: [String]], plates: [String], projectExport: Bool? = nil) {
        self.machines = machines
        self.plates = plates
        self.projectExport = projectExport
    }

    static func preferredModel(scope: String, printers: [StudioRecord]) -> String {
        let scope = scope.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !scope.isEmpty else { return defaultModel }
        let printer = printers.first { $0.text("name").caseInsensitiveCompare(scope) == .orderedSame }
            ?? printers.first { $0.text("model").caseInsensitiveCompare(scope) == .orderedSame }
        let candidate = printer?.text("model") ?? scope
        return printerModels.first { $0.caseInsensitiveCompare(candidate) == .orderedSame } ?? defaultModel
    }

    func processes(for model: String) -> [String] {
        (machines[model] ?? []).filter(Self.validProcessName)
    }

    private static func validProcessName(_ name: String) -> Bool {
        !name.isEmpty && name.unicodeScalars.count <= 120 && !name.contains("/") && !name.contains("\\")
    }

    func preferredProcess(for model: String) -> String? {
        let names = processes(for: model)
        return names.first { $0.hasPrefix("0.20mm Standard") } ?? names.first
    }

    var preferredPlate: String? {
        plates.contains("Textured PEI Plate") ? "Textured PEI Plate" : plates.first
    }

    static func selectingModel(_ model: String, in draft: StudioFields, saved: StudioFields?, installed: Self?) -> StudioFields {
        guard draft["machine"]?.string != model else { return draft }
        var next = draft
        next["machine"] = .string(model)
        let previous = saved?["machine"]?.string == model ? saved : nil
        next["preset"] = previous?["preset"] ?? installed?.preferredProcess(for: model).map(StudioValue.string)
        if installed?.plates.contains(draft["plate"]?.string ?? "") != true {
            next["plate"] = previous?["plate"] ?? installed?.preferredPlate.map(StudioValue.string)
        }
        return next
    }

    static func canSave(_ draft: StudioFields, saved: StudioFields?, installed: Self?) -> Bool {
        guard let model = draft["machine"]?.string, printerModels.contains(model),
              let process = draft["preset"]?.string, validProcessName(process),
              let plate = draft["plate"]?.string, !plate.isEmpty else { return false }
        let sameModel = saved?["machine"]?.string == model
        let retainsProcess = sameModel && saved?["preset"]?.string == process
        let retainsPlate = sameModel && saved?["plate"]?.string == plate
        return (retainsProcess || installed?.processes(for: model).contains(process) == true)
            && (retainsPlate || installed?.plates.contains(plate) == true)
    }
}
