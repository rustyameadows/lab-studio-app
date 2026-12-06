import Foundation
import Vision

nonisolated struct StudioLabelScan: Sendable {
    enum TextReading: Sendable {
        case recognized([String])
        case unavailable
    }

    let barcode: String?
    let text: TextReading

    static func lookupCode(typed: String, scan: StudioLabelScan?) -> String {
        let typed = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        return typed.isEmpty ? scan?.barcode ?? "" : typed
    }

    @concurrent static func recognize(_ data: Data) async -> StudioLabelScan {
        let handler = VNImageRequestHandler(data: data, options: [:])
        let barcode = VNDetectBarcodesRequest()
        let code: String? = if (try? handler.perform([barcode])) != nil {
            barcode.results?.compactMap(\.payloadStringValue).first
        } else {
            nil
        }
        guard !Task.isCancelled else { return StudioLabelScan(barcode: code, text: .unavailable) }

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.automaticallyDetectsLanguage = true
        request.usesLanguageCorrection = false
        do {
            try handler.perform([request])
            let lines = (request.results ?? []).compactMap {
                $0.topCandidates(1).first?.string.trimmingCharacters(in: .whitespacesAndNewlines)
            }.filter { !$0.isEmpty }
            return StudioLabelScan(barcode: code, text: .recognized(lines))
        } catch {
            return StudioLabelScan(barcode: code, text: .unavailable)
        }
    }
}
