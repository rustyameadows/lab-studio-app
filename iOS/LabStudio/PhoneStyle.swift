import SwiftUI
import UIKit

enum PhoneColor {
    static let paper = adaptive(light: 0xf5f5f5, dark: 0x101010)
    static let panel = adaptive(light: 0xffffff, dark: 0x1c1c1c)
    static let ink = adaptive(light: 0x121212, dark: 0xf5f5f5)
    static let muted = adaptive(light: 0x575757, dark: 0xbfbfbf)
    static let accent = adaptive(light: 0x161616, dark: 0xeeeeee)
    static let selection = adaptive(light: 0xe5e5e5, dark: 0x303030)
    static let problem = adaptive(light: 0x242424, dark: 0xeeeeee)
    static let actionFill = adaptive(light: 0x161616, dark: 0x444444)

    private static func adaptive(light: UInt32, dark: UInt32) -> Color {
        // SwiftUI also resolves dynamic colors on its rendering executor.
        let provider: @Sendable (UITraitCollection) -> UIColor = { traits in
            let value = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat((value >> 16) & 255) / 255,
                           green: CGFloat((value >> 8) & 255) / 255,
                           blue: CGFloat(value & 255) / 255, alpha: 1)
        }
        return Color(uiColor: UIColor(dynamicProvider: provider))
    }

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
        .background(PhoneColor.selection, in: Capsule())
    }
}

struct PhoneProblem: View {
    let message: String

    var body: some View {
        Label(message, systemImage: "exclamationmark.circle")
            .font(.footnote)
            .foregroundStyle(PhoneColor.problem)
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
