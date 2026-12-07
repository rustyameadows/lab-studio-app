import SwiftUI

enum PhoneDesignCanvasPattern: String, CaseIterable, Identifiable {
    case dots = "Dots"
    case grid = "Grid"
    case plain = "Plain"

    var id: Self { self }
}

struct PhoneDesignBackdrop: View {
    let pattern: PhoneDesignCanvasPattern
    let color: String

    var body: some View {
        let fill = color.isEmpty ? PhoneColor.panel : PhoneColor.filament(color)
        fill.overlay {
            if pattern != .plain {
                Canvas { context, size in
                    var marks = Path()
                    let spacing: CGFloat = 22
                    let columns = stride(from: spacing / 2, to: size.width, by: spacing)
                    let rows = stride(from: spacing / 2, to: size.height, by: spacing)
                    if pattern == .dots {
                        for x in columns {
                            for y in rows { marks.addEllipse(in: CGRect(x: x, y: y, width: 1.5, height: 1.5)) }
                        }
                        context.fill(marks, with: .color(ink.opacity(0.16)))
                    } else {
                        for x in columns {
                            marks.move(to: CGPoint(x: x, y: 0))
                            marks.addLine(to: CGPoint(x: x, y: size.height))
                        }
                        for y in rows {
                            marks.move(to: CGPoint(x: 0, y: y))
                            marks.addLine(to: CGPoint(x: size.width, y: y))
                        }
                        context.stroke(marks, with: .color(ink.opacity(0.12)), lineWidth: 1)
                    }
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 20))
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var ink: Color {
        guard let channels = UInt32(color.dropFirst(), radix: 16) else { return .primary }
        let red = Double((channels >> 16) & 255)
        let green = Double((channels >> 8) & 255)
        let blue = Double(channels & 255)
        return red * 0.299 + green * 0.587 + blue * 0.114 < 140 ? .white : .black
    }
}

struct PhoneDesignCanvasSettings: View {
    @Environment(\.dismiss) private var dismiss
    @Binding var pattern: PhoneDesignCanvasPattern
    @Binding var background: String
    @Binding var regionOutlines: Bool

    var body: some View {
        NavigationStack {
            Form {
                Picker("Pattern", selection: $pattern) {
                    ForEach(PhoneDesignCanvasPattern.allCases) { Text($0.rawValue).tag($0) }
                }
                ColorPicker("Background", selection: Binding(
                    get: { background.isEmpty ? PhoneColor.panel : PhoneColor.filament(background) },
                    set: { background = PhoneColor.hex($0) }
                ), supportsOpacity: false)
                if !background.isEmpty { Button("Use System Background") { background = "" } }
                Toggle("Region Outlines", isOn: $regionOutlines)
            }
            .navigationTitle("Canvas")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
