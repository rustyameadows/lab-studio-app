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
        if let studio {
            let deadlines: [Date?] = [studio.staleDate, studio.featuredPrinter?.staleDate]
            for deadline in Set(deadlines.compactMap { $0 }).sorted() where deadline > now {
                entries.append(.init(date: deadline, studio: studio))
            }
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

private struct StudioWidgetEntry: TimelineEntry {
    let date: Date
    let studio: StudioWidgetSnapshot?

    var isStale: Bool { studio.map { date >= $0.staleDate } ?? false }

    static var example: Self {
        let now = Date.now
        return Self(date: now, studio: .init(observedAt: now, filamentCount: 12, swatchedCount: 4, deviceCount: 2,
            featuredFilament: .init(name: "Ice Blue", colorHex: "699AD1"),
            printers: [.init(id: "example", name: "P2S", phase: .printing, progress: 42, reportedAt: now)], isDemo: true))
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
                StudioReportAge(observedAt: studio.observedAt, isStale: entry.isStale, isDemo: studio.isDemo)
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
            if let studio = entry.studio, let printer = studio.featuredPrinter {
                let phase = printer.displayPhase(at: entry.date)
                Label(printer.name, systemImage: "printer")
                    .font(.headline)
                    .lineLimit(1)
                    .privacySensitive()
                Text(status(phase, progress: printer.progress)).font(.caption).lineLimit(1)
                if phase.hasActiveJob, let progress = printer.progress, !isAccessory {
                    ProgressView(value: Double(progress), total: 100)
                        .accessibilityLabel("Print progress")
                }
                StudioReportAge(observedAt: printer.reportedAt, isStale: !phase.needsFreshReport, isDemo: studio.isDemo)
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

    private func status(_ phase: StudioWidgetSnapshot.Printer.Phase, progress: Int?) -> String {
        guard phase.hasActiveJob, let progress else { return phase.title }
        return phase.title + " " + (Double(progress) / 100).formatted(.percent)
    }
}

private struct StudioReportAge: View {
    let observedAt: Date?
    let isStale: Bool
    let isDemo: Bool

    var body: some View {
        if observedAt != nil || isDemo {
            HStack(spacing: 4) {
                if isDemo { Text(observedAt == nil ? "Demo" : "Demo ·") }
                if let observedAt {
                    Text(isStale ? "Last report" : "Updated")
                    Text(observedAt, style: .relative)
                }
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
