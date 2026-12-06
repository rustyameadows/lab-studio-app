import SwiftUI
import UIKit

enum PhoneColor {
    static let paper = Color(red: 0.96, green: 0.95, blue: 0.92)
    static let panel = Color(red: 0.99, green: 0.98, blue: 0.96)
    static let ink = Color(red: 0.10, green: 0.16, blue: 0.14)
    static let muted = Color(red: 0.32, green: 0.38, blue: 0.34)
    static let accent = Color(red: 0.13, green: 0.36, blue: 0.29)
    static let mint = Color(red: 0.89, green: 0.94, blue: 0.84)

    static func filament(_ hex: String) -> Color {
        let text = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        guard text.count == 6, let code = UInt32(text, radix: 16) else { return .gray }
        return Color(red: Double((code >> 16) & 255) / 255,
                     green: Double((code >> 8) & 255) / 255, blue: Double(code & 255) / 255)
    }

    static func hex(_ color: Color) -> String {
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        UIColor(color).getRed(&red, green: &green, blue: &blue, alpha: nil)
        func byte(_ component: CGFloat) -> Int {
            guard component.isFinite else { return 0 }
            return Int((min(1, max(0, component)) * 255).rounded())
        }
        return String(format: "#%02x%02x%02x", byte(red), byte(green), byte(blue))
    }
}

struct PhoneHeading: View {
    let title: String
    var detail: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.system(.largeTitle, design: .rounded, weight: .bold))
                .tracking(-1.7)
                .accessibilityAddTraits(.isHeader)
            if let detail {
                Text(detail).font(.subheadline).foregroundStyle(PhoneColor.muted)
            }
        }
        .foregroundStyle(PhoneColor.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PhoneTag: View {
    let title: String
    var icon: String? = nil

    var body: some View {
        HStack(spacing: 5) {
            if let icon { Image(systemName: icon) }
            Text(title)
        }
        .font(.caption.weight(.semibold))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .foregroundStyle(PhoneColor.accent)
        .background(PhoneColor.mint, in: Capsule())
    }
}

struct PhoneProblem: View {
    let message: String

    var body: some View {
        Label(message, systemImage: "exclamationmark.circle")
            .font(.footnote)
            .foregroundStyle(Color(red: 0.58, green: 0.23, blue: 0.12))
            .accessibilityLabel("Error. \(message)")
    }
}

struct PhoneStudioPhoto<Content: View>: View {
    @Environment(PhoneStudio.self) private var studio
    let resource: String
    var revision: Int? = nil
    @ViewBuilder var content: (AsyncImagePhase) -> Content
    @State private var result: (key: PhonePhotoKey, phase: AsyncImagePhase)?

    private struct Request: Equatable {
        let connection: UUID
        let key: PhonePhotoKey?
        let online: Bool
    }

    var body: some View {
        let request = Request(connection: studio.connectionID, key: studio.photoKey(for: resource, revision: revision), online: studio.online)
        let phase: AsyncImagePhase = result?.key == request.key ? result?.phase ?? .empty : .empty
        return content(phase)
            .task(id: request) {
                guard let key = request.key else { return }
                do {
                    let data = try await studio.photo(for: key, connection: request.connection)
                    guard !Task.isCancelled else { return }
                    if let data {
                        guard let image = UIImage(data: data) else { throw StudioAPIError.response }
                        result = (key, .success(Image(uiImage: image)))
                    } else {
                        result = (key, .empty)
                    }
                } catch where !Task.isCancelled { result = (key, .failure(error)) }
                catch {}
            }
    }
}

struct PhoneShare: ViewModifier {
    @Binding var url: URL?

    func body(content: Content) -> some View {
        content.sheet(item: Binding(
            get: { url.map(PhoneShareItem.init) },
            set: { if $0 == nil { url = nil } }
        )) { item in
            PhoneShareController(item: item.url)
                .presentationDetents([.medium, .large])
        }
    }
}

private struct PhoneShareItem: Identifiable {
    let url: URL
    var id: URL { url }
}

private struct PhoneShareController: UIViewControllerRepresentable {
    let item: URL

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [item], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
