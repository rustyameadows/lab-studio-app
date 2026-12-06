import AppIntents
import Foundation

struct StudioPrinterConfiguration: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Printer Status"
    static let description = IntentDescription("Choose a printer or leave the selection empty to follow the active print.")

    @Parameter(title: "Printer") var printer: StudioPrinterEntity?
}

nonisolated struct StudioPrinterEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Printer")
    static let defaultQuery = StudioPrinterEntityQuery()

    let id: String
    let name: String

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", image: .init(systemName: "printer"))
    }
}

nonisolated struct StudioPrinterEntityQuery: EntityQuery {
    func entities(for identifiers: [StudioPrinterEntity.ID]) async throws -> [StudioPrinterEntity] {
        let available = Dictionary(suggestions().map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return identifiers.compactMap { identifier in
            guard StudioWidgetPrinterSelection(id: identifier) != nil else { return nil }
            // Keep a saved selection distinct from the automatic choice when moving between Studios.
            return available[identifier] ?? StudioPrinterEntity(id: identifier, name: "Unavailable printer")
        }
    }

    func suggestedEntities() async throws -> [StudioPrinterEntity] { suggestions() }

    private func suggestions() -> [StudioPrinterEntity] {
        guard let snapshot = StudioWidgetStore.load() else { return [] }
        return snapshot.printers.compactMap { printer in
            guard let selection = snapshot.widgetSelection(for: printer) else { return nil }
            return StudioPrinterEntity(id: selection.id, name: printer.name)
        }
    }
}
