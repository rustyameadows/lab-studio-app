import SwiftUI
import WidgetKit

@available(iOS 18.0, macOS 26.0, *)
struct StudioLibraryControl: ControlWidget {
    var body: some ControlWidgetConfiguration { StudioControlPresentation(destination: .library).configuration }
}

@available(iOS 18.0, macOS 26.0, *)
struct StudioBenchControl: ControlWidget {
    var body: some ControlWidgetConfiguration { StudioControlPresentation(destination: .bench).configuration }
}

@available(iOS 18.0, macOS 26.0, *)
struct StudioDevicesControl: ControlWidget {
    var body: some ControlWidgetConfiguration { StudioControlPresentation(destination: .devices).configuration }
}

@available(iOS 18.0, macOS 26.0, *)
private struct StudioControlPresentation {
    let destination: StudioShortcutRoute

    var configuration: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "LabStudio.Open.\(destination.rawValue)") {
            ControlWidgetButton(action: OpenStudioControlIntent(destination)) {
                Label { Text(title) } icon: { Image(systemName: symbol) }
            }
        }
        .displayName(title)
        .description(summary)
    }

    private var title: LocalizedStringResource {
        switch destination {
        case .library: "Filament Library"
        case .bench: "Swatch Bench"
        case .devices: "Devices"
        }
    }

    private var symbol: String {
        switch destination {
        case .library: "circle.hexagongrid"
        case .bench: "square.stack.3d.up"
        case .devices: "printer"
        }
    }

    private var summary: LocalizedStringResource {
        switch destination {
        case .library: "Open your filaments and catalog."
        case .bench: "Open the swatch queue and print tools."
        case .devices: "Open printer status and recorded spool loads."
        }
    }
}
