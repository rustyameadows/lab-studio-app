import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

@main struct LabelScanSmoke {
    private enum FixtureError: Error { case rasterization(String), visionTextUnavailable }

    static func main() async throws {
        let code = "123456"
        let scan = await StudioLabelScan.recognize(try label())
        precondition(scan.barcode == code, "Vision did not read fixture barcode: \(scan.barcode ?? "nil").")
        guard case .recognized(let lines) = scan.text else { throw FixtureError.visionTextUnavailable }
        let detected = lines.joined(separator: " ").uppercased()
        for text in ["LAB STUDIO", "MATTE PLA", "1.75 MM"] {
            precondition(detected.contains(text), "Fixture OCR omitted \(text): \(detected)")
        }
        precondition(StudioLabelScan.lookupCode(typed: "", scan: scan) == code)
        precondition(StudioLabelScan.lookupCode(typed: " MY-TYPED-CODE ", scan: scan) == "MY-TYPED-CODE")
        precondition(StudioLabelScan.lookupCode(typed: "", scan: nil).isEmpty)
        let corrupt = await StudioLabelScan.recognize(Data([0, 1, 2]))
        precondition(corrupt.barcode == nil)
        guard case .unavailable = corrupt.text else { preconditionFailure("Malformed image produced text.") }
        print("Passed real on-device Vision text and Code 128 recognition, typed-code priority, removal, and malformed image handling.")
    }

    private static func label() throws -> Data {
        let width = 1100
        let height = 700
        guard let canvas = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                     bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                     bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw FixtureError.rasterization("label canvas") }
        canvas.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        canvas.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let font = CTFontCreateWithName("Helvetica-Bold" as CFString, 72, nil)
        let textColor = CGColor(red: 0, green: 0, blue: 0, alpha: 1)
        for (text, baseline) in [("LAB STUDIO", 545.0), ("MATTE PLA", 420.0), ("1.75 MM", 295.0)] {
            let label = NSAttributedString(string: text, attributes: [
                NSAttributedString.Key(kCTFontAttributeName as String): font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): textColor,
            ])
            canvas.textPosition = CGPoint(x: 105, y: baseline)
            CTLineDraw(CTLineCreateWithAttributedString(label), canvas)
        }
        // Code 128 C fixture: start, 12, 34, 56, checksum 44, stop.
        let runs = "2112321122321311233311211321312331112".compactMap(\.wholeNumberValue)
        canvas.setFillColor(textColor)
        var left = 105
        for (index, modules) in runs.enumerated() {
            let width = modules * 6
            if index.isMultiple(of: 2) { canvas.fill(CGRect(x: left, y: 70, width: width, height: 105)) }
            left += width
        }

        guard let image = canvas.makeImage() else { throw FixtureError.rasterization("prepared label") }
        let data = NSMutableData()
        guard let output = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { throw FixtureError.rasterization("label image encoder") }
        CGImageDestinationAddImage(output, image, nil)
        guard CGImageDestinationFinalize(output) else { throw FixtureError.rasterization("encode label image") }
        return data as Data
    }
}
