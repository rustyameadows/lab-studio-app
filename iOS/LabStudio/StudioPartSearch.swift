import Foundation

nonisolated struct StudioPartSearch {
    private struct Term {
        let value: String
        let allowsPrefix: Bool
    }

    private static let multiplication = try! NSRegularExpression(pattern: #"(?<=\p{Nd})\s*[x×]\s*(?=\p{Nd})"#)
    private static let millimeters = try! NSRegularExpression(pattern: #"(?<=\p{Nd})(?=mm(?![\p{L}\p{N}_]))"#)
    private static let words = try! NSRegularExpression(pattern: #"[\p{L}\p{N}]+(?:[./-][\p{L}\p{N}]+)*"#)
    private static let fields = ["name", "category", "specification", "material", "kit", "location", "notes"]

    private let terms: [Term]

    init(_ query: String) {
        terms = Self.tokens(query).map { token in
            Term(value: token, allowsPrefix: token.unicodeScalars.allSatisfy { CharacterSet.letters.contains($0) })
        }
    }

    func matches(_ row: StudioRecord) -> Bool {
        guard !terms.isEmpty else { return true }
        let tokens = Self.tokens(Self.fields.map { row.text($0) }.joined(separator: " "))
        return terms.allSatisfy { term in
            tokens.contains { token in
                if term.allowsPrefix { return token.unicodeScalars.starts(with: term.value.unicodeScalars) }
                return token.unicodeScalars.elementsEqual(term.value.unicodeScalars)
            }
        }
    }

    private static func tokens(_ text: String) -> [String] {
        // Follow the host's part_terms. Keep fractions, thread pitches and decimals intact.
        let folded = text.folding(options: .caseInsensitive, locale: Locale(identifier: "en_US_POSIX"))
        let dimensions = multiplication.stringByReplacingMatches(in: folded, range: NSRange(folded.startIndex..., in: folded), withTemplate: " ")
        let normalized = millimeters.stringByReplacingMatches(in: dimensions, range: NSRange(dimensions.startIndex..., in: dimensions), withTemplate: " ")
        let source = normalized as NSString
        return words.matches(in: normalized, range: NSRange(location: 0, length: source.length)).map { source.substring(with: $0.range) }
    }
}
