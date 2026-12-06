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
        if #available(iOS 18.0, macOS 26.0, *) {
            StudioLibraryControl()
            StudioBenchControl()
            StudioDevicesControl()
        }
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
        AppIntentConfiguration(kind: "LabStudio.Printer", intent: StudioPrinterConfiguration.self,
                               provider: StudioPrinterTimelineProvider()) { entry in
            StudioPrinterStatus(entry: entry)
                .containerBackground(.background, for: .widget)
                .widgetURL(entry.printerURL)
        }
        .configurationDisplayName("Printer Status")
        .description("Follow a selected printer or the active print in Lab Studio.")
        .supportedFamilies(families)
    }

    private var families: [WidgetFamily] {
        #if os(iOS)
        [.systemSmall, .accessoryRectangular, .accessoryCircular, .accessoryInline]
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
        completion(StudioWidgetEntry.timeline(studio: StudioWidgetStore.load()))
    }
}

private struct StudioPrinterTimelineProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> StudioWidgetEntry { .example }

    func snapshot(for configuration: StudioPrinterConfiguration, in context: Context) async -> StudioWidgetEntry {
        context.isPreview ? .example : .init(date: .now, studio: StudioWidgetStore.load(), printerID: configuration.printer?.id)
    }

    func timeline(for configuration: StudioPrinterConfiguration, in context: Context) async -> Timeline<StudioWidgetEntry> {
        StudioWidgetEntry.timeline(studio: StudioWidgetStore.load(), printerID: configuration.printer?.id)
    }
}

private struct StudioWidgetEntry: TimelineEntry {
    let date: Date
    let studio: StudioWidgetSnapshot?
    var printerID: String? = nil

    var isStale: Bool { studio.map { date >= $0.staleDate } ?? false }
    var printer: StudioWidgetSnapshot.Printer? { studio?.printer(forWidgetSelection: printerID) }
    var printerURL: URL {
        printerID.flatMap(StudioWidgetPrinterSelection.init(id:))?.url ?? StudioShortcutRoute.devices.url
    }

    static func timeline(studio: StudioWidgetSnapshot?, printerID: String? = nil) -> Timeline<Self> {
        let now = Date.now
        let current = Self(date: now, studio: studio, printerID: printerID)
        var entries = [current]
        if let studio {
            let deadlines: [Date?] = [studio.staleDate, current.printer?.staleDate]
            for deadline in Set(deadlines.compactMap { $0 }).sorted() where deadline > now {
                entries.append(.init(date: deadline, studio: studio, printerID: printerID))
            }
        }
        return Timeline(entries: entries, policy: .never)
    }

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
        #if os(iOS)
        switch family {
        case .accessoryCircular:
            circularStatus
        case .accessoryInline:
            Label(summary, systemImage: statusSymbol)
        default:
            detailedStatus
        }
        #else
        detailedStatus
        #endif
    }

    private var detailedStatus: some View {
        VStack(alignment: .leading, spacing: isAccessory ? 2 : 6) {
            if let studio = entry.studio, let printer, let phase {
                Label(printer.name, systemImage: "printer")
                    .font(.headline)
                    .lineLimit(1)
                    .privacySensitive()
                Text(status).font(.caption).lineLimit(1)
                if let progress, !isAccessory {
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

    #if os(iOS)
    @ViewBuilder
    private var circularStatus: some View {
        if let progress {
            Gauge(value: Double(progress), in: 0...100) {
                Image(systemName: statusSymbol).accessibilityHidden(true)
            } currentValueLabel: {
                Text(Double(progress) / 100, format: .percent)
                    .font(.caption2.monospacedDigit())
                    .minimumScaleFactor(0.7)
            }
            .gaugeStyle(.accessoryCircular)
            .accessibilityLabel("Printer status")
            .accessibilityValue(summary)
        } else {
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: statusSymbol)
                    .font(.title3)
                    .accessibilityHidden(true)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(summary)
        }
    }
    #endif

    private var isAccessory: Bool {
        #if os(iOS)
        family == .accessoryRectangular
        #else
        false
        #endif
    }

    private var emptyStatus: String {
        guard let studio = entry.studio else { return "Open Lab Studio to update." }
        if entry.printerID != nil { return "Printer unavailable" }
        return studio.deviceCount == 0 ? "No printers" : "Status unavailable"
    }

    private var printer: StudioWidgetSnapshot.Printer? { entry.printer }
    private var phase: StudioWidgetSnapshot.Printer.Phase? { printer?.displayPhase(at: entry.date) }
    private var progress: Int? { phase?.hasActiveJob == true ? printer?.progress : nil }

    private var summary: String {
        entry.studio?.isDemo == true ? "Demo · " + status : status
    }

    private var status: String {
        guard let phase else { return emptyStatus }
        return progress.map { phase.title + " " + (Double($0) / 100).formatted(.percent) } ?? phase.title
    }

    private var statusSymbol: String {
        switch phase {
        case .printing: "printer"
        case .paused: "pause.fill"
        case .finished: "checkmark"
        case .failed: "exclamationmark.triangle"
        case .offline: "wifi.slash"
        case .stale: "clock"
        default: "printer"
        }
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
