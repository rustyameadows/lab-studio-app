import AppIntents
import Foundation

nonisolated extension StudioShortcutRoute: AppEnum {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Lab Studio Screen")
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .library: DisplayRepresentation(title: "Filament Library"),
        .bench: DisplayRepresentation(title: "Swatch Bench"),
        .devices: DisplayRepresentation(title: "Devices"),
    ]
}

struct OpenStudioControlIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Lab Studio Screen"

    @Parameter(title: "Screen") var target: StudioShortcutRoute

    init() {}

    init(_ route: StudioShortcutRoute) { target = route }

    @MainActor
    func perform() async throws -> some IntentResult {
        target.request()
        return .result()
    }
}
