import SwiftUI
import WidgetKit

@main
struct StudioWidgets: WidgetBundle {
    var body: some Widget {
        StudioOverviewWidget()
        StudioPrinterWidget()
        #if os(iOS)
        StudioPrintLiveActivity()
        #endif
    }
}

private struct StudioOverviewWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LabStudio.Overview", provider: StudioTimelineProvider()) { entry in
            StudioOverview(entry: entry)
                .containerBackground(.background, for: .widget)
        }
        .configurationDisplayName("Lab Studio")
        .description("See your filaments, swatches, and devices at a glance.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

private struct StudioPrinterWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LabStudio.Printer", provider: StudioTimelineProvider()) { entry in
            StudioPrinterStatus(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(StudioShortcutRoute.devices.url)
        }
        .configurationDisplayName("Printer Status")
        .description("See the most recent printer report from Lab Studio.")
        .supportedFamilies(families)
    }

    private var families: [WidgetFamily] {
        #if os(iOS)
        [.systemSmall, .accessoryRectangular]
        #else
        [.systemSmall]
        #endif
    }
}

private struct StudioTimelineProvider: TimelineProvider {
    func placeholder(in context: Context) -> StudioWidgetEntry { .example }

    func getSnapshot(in context: Context, completion: @escaping (StudioWidgetEntry) -> Void) {
        completion(context.isPreview ? .example : .init(date: .now, studio: StudioWidgetStore.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<StudioWidgetEntry>) -> Void) {
        let now = Date.now
        let studio = StudioWidgetStore.load()
        var entries = [StudioWidgetEntry(date: now, studio: studio)]
        if let studio, studio.staleDate > now {
            entries.append(.init(date: studio.staleDate, studio: studio))
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

private struct StudioWidgetEntry: TimelineEntry {
    let date: Date
    let studio: StudioWidgetSnapshot?

    var isStale: Bool { studio.map { date >= $0.staleDate } ?? false }

    static var example: Self {
        Self(date: .now, studio: .init(observedAt: .now, filamentCount: 12, swatchedCount: 4, deviceCount: 2,
            featuredFilament: .init(name: "Ice Blue", colorHex: "699AD1"),
            printers: [.init(id: "example", name: "P2S", phase: .printing, progress: 42)], isDemo: true))
    }
}

private struct StudioOverview: View {
    @Environment(\.widgetFamily) private var family
    let entry: StudioWidgetEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Lab Studio", systemImage: "circle.grid.2x2")
                .font(.headline)
                .lineLimit(1)
            if let studio = entry.studio {
                if family == .systemMedium {
                    HStack(spacing: 8) {
                        Link(destination: StudioShortcutRoute.library.url) {
                            StudioMetric(value: studio.filamentCount, label: "Filaments")
                        }
                        Link(destination: StudioShortcutRoute.bench.url) {
                            StudioMetric(value: studio.swatchedCount, label: "Swatched")
                        }
                        Link(destination: StudioShortcutRoute.devices.url) {
                            StudioMetric(value: studio.deviceCount, label: "Devices")
                        }
                    }
                } else {
                    HStack(spacing: 6) {
                        StudioMetric(value: studio.filamentCount, label: "Filaments")
                        StudioMetric(value: studio.swatchedCount, label: "Swatched")
                    }
                }
                if let filament = studio.featuredFilament {
                    HStack(spacing: 6) {
                        Circle().fill(filament.displayColor).frame(width: 9, height: 9).accessibilityHidden(true)
                        Text(filament.name).lineLimit(1).privacySensitive()
                    }
                    .font(.caption)
                }
                StudioReportAge(entry: entry)
            } else {
                Text("Open Lab Studio to update.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(StudioShortcutRoute.library.url)
    }
}

private struct StudioMetric: View {
    let value: Int
    let label: LocalizedStringKey

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(value.formatted()).font(.title3.bold()).monospacedDigit()
            Text(label).font(.caption2).foregroundStyle(.secondary)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

private struct StudioPrinterStatus: View {
    @Environment(\.widgetFamily) private var family
    let entry: StudioWidgetEntry

    var body: some View {
        VStack(alignment: .leading, spacing: isAccessory ? 2 : 6) {
            if let printer = entry.studio?.featuredPrinter {
                Label(printer.name, systemImage: "printer")
                    .font(.headline)
                    .lineLimit(1)
                    .privacySensitive()
                Text(status(printer)).font(.caption).lineLimit(1)
                if let progress = printer.progress, !isAccessory {
                    ProgressView(value: Double(progress), total: 100)
                        .accessibilityLabel("Print progress")
                }
                StudioReportAge(entry: entry)
            } else {
                Label("Devices", systemImage: "printer").font(.headline)
                Text(emptyStatus)
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private var isAccessory: Bool {
        #if os(iOS)
        family == .accessoryRectangular
        #else
        false
        #endif
    }

    private var emptyStatus: LocalizedStringKey {
        guard let studio = entry.studio else { return "Open Lab Studio to update." }
        return studio.deviceCount == 0 ? "No printers" : "Status unavailable"
    }

    private func status(_ printer: StudioWidgetSnapshot.Printer) -> String {
        guard let progress = printer.progress else { return printer.phase.title }
        return printer.phase.title + " " + (Double(progress) / 100).formatted(.percent)
    }
}

private struct StudioReportAge: View {
    let entry: StudioWidgetEntry

    var body: some View {
        if let studio = entry.studio {
            HStack(spacing: 4) {
                if studio.isDemo { Text("Demo ·") }
                Text(entry.isStale ? "Last report" : "Updated")
                Text(studio.observedAt, style: .relative)
            }
            .font(.caption2)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .accessibilityElement(children: .combine)
        }
    }
}

private extension StudioWidgetSnapshot.Filament {
    var displayColor: Color {
        let value = UInt32(colorHex, radix: 16) ?? 0x96918A
        return Color(red: Double((value >> 16) & 255) / 255,
                     green: Double((value >> 8) & 255) / 255,
                     blue: Double(value & 255) / 255)
    }
}
