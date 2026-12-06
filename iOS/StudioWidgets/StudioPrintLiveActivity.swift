#if os(iOS)
import ActivityKit
import SwiftUI
import WidgetKit

struct StudioPrintLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: StudioPrintActivityAttributes.self) { context in
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Label(context.attributes.printerName, systemImage: "printer")
                        .font(.headline).privacySensitive().lineLimit(1)
                    Spacer()
                    if context.attributes.isDemo { Text("Demo").font(.caption) }
                }
                StudioActivityReport(state: context.state, isStale: context.isStale)
            }
            .padding()
            .widgetURL(StudioShortcutRoute.devices.url)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.attributes.printerName, systemImage: "printer")
                        .lineLimit(1).privacySensitive()
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if context.attributes.isDemo { Text("Demo").font(.caption) }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    StudioActivityReport(state: context.state, isStale: context.isStale)
                }
            } compactLeading: {
                Image(systemName: "printer").accessibilityLabel("Printer")
            } compactTrailing: {
                if context.isStale {
                    Image(systemName: "clock").accessibilityLabel("Out of date")
                } else if let progress = context.state.progress {
                    Text(Double(progress) / 100, format: .percent).monospacedDigit()
                } else {
                    Image(systemName: "ellipsis").accessibilityLabel(context.state.phase.title)
                }
            } minimal: {
                Image(systemName: context.isStale ? "clock" : "printer")
                    .accessibilityLabel(context.isStale ? "Out of date" : "Printer")
            }
            .widgetURL(StudioShortcutRoute.devices.url)
        }
    }
}

private struct StudioActivityReport: View {
    let state: StudioPrintActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(isStale ? "Last report" : state.phase.title)
                Spacer()
                if !isStale, let progress = state.progress { Text(Double(progress) / 100, format: .percent).monospacedDigit() }
            }
            if !isStale, let progress = state.progress {
                ProgressView(value: Double(progress), total: 100)
                    .accessibilityLabel("Print progress")
            }
            if isStale {
                Text(state.reportedAt, style: .relative)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}
#endif
