import AppKit
@preconcurrency import AVFoundation
import ImageIO
import SwiftUI
import Synchronization
import UniformTypeIdentifiers
import Vision

struct StudioLabelIntake: View {
    @Binding var photo: String?
    @Binding var barcode: String
    var preparing: Binding<Bool>? = nil

    var body: some View {
        StudioPhotoAttachment(photo: $photo, barcode: $barcode, preparing: preparing)
    }
}

struct StudioPrintPhotoIntake: View {
    @Binding var photo: String?
    var preparing: Binding<Bool>? = nil

    var body: some View {
        StudioPhotoAttachment(photo: $photo, barcode: nil, preparing: preparing)
    }
}

private struct StudioPhotoAttachment: View {
    @Binding var photo: String?
    let barcode: Binding<String>?
    let preparing: Binding<Bool>?
    @State private var importer = false
    @State private var showingCamera = false
    @State private var processing: Task<Void, Never>?
    @State private var suggestion: String?
    @State private var status: String?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            if let photo, let image = Self.thumbnail(photo) {
                Image(nsImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: 220, maxHeight: 128)
                    .clipShape(.rect(cornerRadius: 8))
                    .accessibilityLabel(barcode == nil ? "Attached print photo" : "Attached spool label")
            }
            HStack(spacing: 9) {
                Button("Choose Photo…", systemImage: "photo") { importer = true }
                if barcode != nil {
                    Button("Use Camera…", systemImage: "camera") { showingCamera = true }
                }
                if photo != nil {
                    Button("Remove Photo") {
                        processing?.cancel()
                        processing = nil
                        photo = nil
                        status = nil
                        error = nil
                        suggestion = nil
                    }
                }
                if processing != nil {
                    ProgressView().controlSize(.small).accessibilityLabel("Preparing photo")
                }
            }
            if let suggestion, let barcode {
                HStack(spacing: 7) {
                    Text("Detected barcode \(suggestion)")
                        .font(.caption).textSelection(.enabled)
                    Button("Use Barcode") {
                        barcode.wrappedValue = suggestion
                        self.suggestion = nil
                        status = "Review the barcode before saving."
                    }
                    .controlSize(.small)
                }
            }
            if let status { Text(status).font(.caption).foregroundStyle(.secondary) }
            if let error { Label(error, systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(.red) }
        }
        .fileImporter(isPresented: $importer, allowedContentTypes: [.image]) { result in
            switch result {
            case let .success(url): prepare(.file(url))
            case let .failure(failure): error = failure.localizedDescription
            }
        }
        .sheet(isPresented: $showingCamera) {
            StudioCameraSheet { captured in prepare(.captured(captured)) }
        }
        .onChange(of: processing != nil) { _, active in preparing?.wrappedValue = active }
        .onDisappear {
            processing?.cancel()
            preparing?.wrappedValue = false
        }
    }

    private func prepare(_ input: StudioPhotoProcessor.Input) {
        processing?.cancel()
        error = nil
        status = nil
        suggestion = nil
        let scan = barcode != nil
        processing = Task {
            do {
                let result = try await StudioPhotoProcessor.prepare(input, scan: scan)
                try Task.checkCancellation()
                photo = result.dataURL
                if let barcode {
                    if let found = result.barcode, found.count <= 120 {
                        if barcode.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            barcode.wrappedValue = found
                            status = "Barcode detected. Review it before saving."
                        } else if barcode.wrappedValue != found {
                            suggestion = found
                        }
                    } else if result.barcode != nil {
                        status = "The barcode exceeds 120 characters. Enter the product code from the label."
                    } else {
                        status = "No barcode found. Enter the product code from the label."
                    }
                }
            } catch where !Task.isCancelled {
                self.error = error.localizedDescription
            } catch {}
            if !Task.isCancelled { processing = nil }
        }
    }

    private static func thumbnail(_ dataURL: String) -> NSImage? {
        let prefix = StudioPhotoProcessor.jpegPrefix
        guard dataURL.hasPrefix(prefix), let data = Data(base64Encoded: String(dataURL.dropFirst(prefix.count))) else { return nil }
        return NSImage(data: data)
    }
}

private struct StudioCameraSheet: View {
    let onCapture: (Data) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var camera = StudioLabelCamera()
    @State private var ready = false
    @State private var capture: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Capture Spool Label").font(.title3.bold())
            ZStack {
                RoundedRectangle(cornerRadius: 12).fill(.black)
                if ready {
                    StudioCameraPreview(session: camera.session)
                        .clipShape(.rect(cornerRadius: 12))
                        .accessibilityLabel("Live camera preview")
                } else if let error {
                    ContentUnavailableView("Camera unavailable", systemImage: "video.slash",
                                           description: Text(error))
                        .foregroundStyle(.white)
                } else {
                    ProgressView("Starting camera").colorScheme(.dark)
                }
            }
            .frame(width: 480, height: 300)
            if ready {
                if let error { Text(error).foregroundStyle(.red).font(.callout) }
                else { Text("Place the label and its barcode inside the camera view.").foregroundStyle(.secondary) }
            }
            HStack {
                Spacer()
                Button(ready ? "Cancel" : "Close") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Capture", systemImage: "camera") { takePhoto() }
                    .buttonStyle(.borderedProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!ready || capture != nil)
            }
        }
        .padding(20)
        .task {
            do {
                try await camera.start()
                if Task.isCancelled { await camera.stop() } else { ready = true }
            } catch where !Task.isCancelled {
                self.error = error.localizedDescription
            } catch {}
        }
        .onDisappear {
            capture?.cancel()
            Task { await camera.stop() }
        }
    }

    private func takePhoto() {
        error = nil
        capture = Task {
            do {
                let data = try await camera.snapshot()
                try Task.checkCancellation()
                onCapture(data)
                dismiss()
            } catch where !Task.isCancelled {
                self.error = error.localizedDescription
            } catch {}
            if !Task.isCancelled { capture = nil }
        }
    }
}

private struct StudioCameraPreview: NSViewRepresentable {
    let session: AVCaptureSession

    func makeNSView(context: Context) -> StudioCameraPreviewView {
        StudioCameraPreviewView(session: session)
    }

    func updateNSView(_ nsView: StudioCameraPreviewView, context: Context) {}
}

private final class StudioCameraPreviewView: NSView {
    private let preview: AVCaptureVideoPreviewLayer

    init(session: AVCaptureSession) {
        preview = AVCaptureVideoPreviewLayer(session: session)
        super.init(frame: .zero)
        wantsLayer = true
        preview.videoGravity = .resizeAspect
        layer?.addSublayer(preview)
    }

    required init?(coder: NSCoder) { nil }

    override func layout() {
        super.layout()
        preview.frame = bounds
    }
}

private actor StudioLabelCamera {
    // Only this actor configures the session. AppKit uses the same session to display its preview layer.
    nonisolated(unsafe) let session = AVCaptureSession()
    private let output = AVCapturePhotoOutput()
    private var configured = false
    private var receiver: StudioCaptureReceiver?

    func start() async throws {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: break
        case .notDetermined:
            guard await AVCaptureDevice.requestAccess(for: .video) else { throw StudioPhotoError.permission }
        default: throw StudioPhotoError.permission
        }
        try Task.checkCancellation()
        if !configured {
            guard let device = AVCaptureDevice.default(for: .video) else { throw StudioPhotoError.noCamera }
            let input = try AVCaptureDeviceInput(device: device)
            session.beginConfiguration()
            defer { session.commitConfiguration() }
            guard session.canAddInput(input), session.canAddOutput(output) else { throw StudioPhotoError.noCamera }
            if session.canSetSessionPreset(.photo) { session.sessionPreset = .photo }
            session.addInput(input)
            session.addOutput(output)
            configured = true
        }
        session.startRunning()
        guard session.isRunning else { throw StudioPhotoError.noCamera }
    }

    func stop() {
        if session.isRunning { session.stopRunning() }
    }

    func snapshot() async throws -> Data {
        guard session.isRunning, receiver == nil else { throw StudioPhotoError.capture }
        defer { receiver = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let receiver = StudioCaptureReceiver(continuation)
            self.receiver = receiver
            let settings = AVCapturePhotoSettings()
            settings.photoQualityPrioritization = .balanced
            output.capturePhoto(with: settings, delegate: receiver)
        }
    }
}

private nonisolated final class StudioCaptureReceiver: NSObject, AVCapturePhotoCaptureDelegate {
    private let result = Mutex<Result<Data, Error>?>(nil)
    private let continuation: CheckedContinuation<Data, Error>

    init(_ continuation: CheckedContinuation<Data, Error>) {
        self.continuation = continuation
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
        let event: Result<Data, Error> = if let error { .failure(error) }
        else if let data = photo.fileDataRepresentation() { .success(data) }
        else { .failure(StudioPhotoError.capture) }
        result.withLock { $0 = event }
    }

    func photoOutput(_ output: AVCapturePhotoOutput, didFinishCaptureFor resolvedSettings: AVCaptureResolvedPhotoSettings, error: Error?) {
        let event = result.withLock { $0 }
        if let error { continuation.resume(throwing: error) }
        else { continuation.resume(with: event ?? .failure(StudioPhotoError.capture)) }
    }
}

private nonisolated enum StudioPhotoError: LocalizedError {
    case permission, noCamera, capture, badImage, tooLarge, encoding

    var errorDescription: String? {
        switch self {
        case .permission: "Allow Lab Studio under System Settings → Privacy & Security → Camera, or choose a photo file."
        case .noCamera: "Connect a camera or choose a photo file."
        case .capture: "The camera couldn’t take a photo. Try again or choose a photo file."
        case .badImage: "Choose an image macOS can open."
        case .tooLarge: "Choose an image under 48 MB."
        case .encoding: "This photo couldn’t be prepared for the studio. Choose a smaller image."
        }
    }
}

private nonisolated enum StudioPhotoProcessor {
    static let jpegPrefix = "data:image/jpeg;base64,"
    private static let jpegLimit = 900_000
    private static let fileLimit = 48_000_000

    enum Input: Sendable {
        case file(URL)
        case captured(Data)
    }

    struct Prepared: Sendable {
        let dataURL: String
        let barcode: String?
    }

    @concurrent static func prepare(_ input: Input, scan: Bool) async throws -> Prepared {
        let raw: Data
        switch input {
        case let .file(url):
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let file = try FileHandle(forReadingFrom: url)
            defer { try? file.close() }
            raw = try file.read(upToCount: fileLimit + 1) ?? Data()
        case let .captured(data):
            raw = data
        }
        guard raw.count <= fileLimit else { throw StudioPhotoError.tooLarge }
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithData(raw as CFData, nil), CGImageSourceGetCount(source) > 0 else {
            throw StudioPhotoError.badImage
        }
        func thumbnail(max size: Int) -> CGImage? {
            let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                          kCGImageSourceCreateThumbnailWithTransform: true,
                                          kCGImageSourceShouldCacheImmediately: true,
                                          kCGImageSourceThumbnailMaxPixelSize: size]
            return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        }
        guard let initial = thumbnail(max: 2048) else { throw StudioPhotoError.badImage }
        let detected = scan ? barcode(in: initial) : nil
        let sizes = [2048, 1600, 1200, 800, 480]
        for size in sizes {
            try Task.checkCancellation()
            let image = size == sizes[0] ? initial : thumbnail(max: size)
            guard let image else { continue }
            for quality in [0.86, 0.70, 0.54] {
                let buffer = NSMutableData()
                guard let destination = CGImageDestinationCreateWithData(buffer, UTType.jpeg.identifier as CFString, 1, nil) else {
                    throw StudioPhotoError.encoding
                }
                let options = [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary
                CGImageDestinationAddImage(destination, image, options)
                if CGImageDestinationFinalize(destination), buffer.length <= jpegLimit {
                    return Prepared(dataURL: jpegPrefix + (buffer as Data).base64EncodedString(), barcode: detected)
                }
            }
        }
        throw StudioPhotoError.encoding
    }

    private static func barcode(in image: CGImage) -> String? {
        let request = VNDetectBarcodesRequest()
        do {
            try VNImageRequestHandler(cgImage: image, orientation: .up).perform([request])
        } catch {
            return nil
        }
        let candidates = request.results?.compactMap { result -> (String, Float, CGFloat)? in
            guard let text = result.payloadStringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty else { return nil }
            return (text, result.confidence, result.boundingBox.width * result.boundingBox.height)
        }
        return candidates?.max { ($0.1, $0.2) < ($1.1, $1.2) }?.0
    }
}
