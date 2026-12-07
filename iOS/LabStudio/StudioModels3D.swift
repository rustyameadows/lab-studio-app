import UIKit
import MetalKit
import SwiftUI
import simd

struct StudioSpoolPreview: View {
    let colorHex: String
    let finish: String
    let fill: Double?
    let interactive: Bool
    var carrierHex: String? = nil
    var carrierKind: String? = nil
    var filamentDiameter: Double? = nil
    var reelDiameter: Double? = nil
    var profileJSON: Data? = nil
    var remainingGrams: Double? = nil
    var previewPose: SIMD3<Float>? = nil
    var motion = StudioReelPreviewMotion()
    var profileID: String? = nil
    var thumbnailRoll: Float? = nil
    var modelLabel = String(localized: "3D filament reel")

    var body: some View {
        let amount = fill.flatMap { $0.isFinite ? $0 : nil }
        let reel = profileJSON.flatMap(profileReel)
            ?? StudioReelCatalog.profile(profileID).flatMap(profileReel)
            ?? StudioCatalogReel.loose(diameter: filamentDiameter, grams: remainingGrams)
        let weighted = reel.withFillFraction(amount)
        let empty = (weighted.grams ?? amount ?? 1) <= 0 && reel.profile.format == "refill" && reel.profile.appearance.core == "none"
        if let thumbnailRoll {
            if empty {
                Image(systemName: "circle.dashed").foregroundStyle(.secondary)
            } else {
                StudioSpoolThumbnail(key: .init(reel: weighted, color: colorHex, finish: finish, roll: thumbnailRoll))
            }
        } else if empty {
            Label("Empty refill", systemImage: "circle.dashed")
                .font(.callout)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            StudioModelSurface(model: .catalogSpool(weighted, colorHex, finish), interactive: interactive, label: modelLabel,
                               previewPose: previewPose, motion: motion)
        }
    }

    private func profileReel(_ data: Data) -> StudioCatalogReel? {
        StudioCatalogReel(json: data, diameter: filamentDiameter, grams: remainingGrams)
    }
}

private struct StudioSpoolThumbnailKey: Hashable {
    let reel: StudioCatalogReel
    let color: String
    let finish: String
    let roll: Float
}

private struct StudioSpoolThumbnail: View {
    let key: StudioSpoolThumbnailKey
    @State private var snapshot: (key: StudioSpoolThumbnailKey, image: CGImage)?

    var body: some View {
        Group {
            if let snapshot, snapshot.key == key {
                Image(decorative: snapshot.image, scale: 3).resizable().scaledToFit()
            } else {
                Image(systemName: "circle.dashed")
                    .foregroundStyle(PhoneColor.filament(key.color))
            }
        }
        .accessibilityHidden(true)
        .task(id: key) {
            guard let image = await StudioMetalResources.shared?.thumbnail(for: key),
                  !Task.isCancelled else { return }
            snapshot = (key, image)
        }
    }
}

nonisolated enum StudioSTLCamera: String, CaseIterable, Identifiable {
    case orbit, top, front, bottom

    var id: Self { self }
    var title: String { rawValue.capitalized }

    fileprivate var pose: SIMD3<Float>? {
        // STL keeps its physical axes. The normal Metal camera looks in from +Z.
        switch self {
        case .orbit: nil
        case .top: .zero
        case .front: [0, -.pi / 2, 0]
        case .bottom: [.pi, 0, 0]
        }
    }
}

struct StudioSTLPreview: View {
    let data: Data
    let colorHex: String
    var partColors: [String] = []
    var camera = StudioSTLCamera.orbit

    var body: some View {
        StudioModelSurface(model: .stl(data, colorHex, partColors), interactive: true,
                           label: "3D print preview", previewPose: camera.pose,
                           motion: StudioReelPreviewMotion(turnDuration: StudioReelMotion.turnDuration))
    }
}

nonisolated enum StudioDesignCamera: String, CaseIterable, Identifiable {
    case orbit, top, front, back, left, right, bottom
    var id: Self { self }
    var title: String { rawValue.capitalized }

    fileprivate var pose: SIMD3<Float>? {
        switch self {
        case .orbit: nil
        case .top: [0, .pi / 2, 0]
        case .front: .zero
        case .back: [.pi, 0, 0]
        case .left: [.pi / 2, 0, 0]
        case .right: [-.pi / 2, 0, 0]
        case .bottom: [0, -.pi / 2, 0]
        }
    }
}

nonisolated enum StudioDesignVisibility: Hashable {
    case all
    case highlight(Int)
    case isolate(Int)
}

struct StudioDesignPreview: View {
    let data: Data
    let filamentColors: [Int: String]
    var visibility = StudioDesignVisibility.all
    var camera = StudioDesignCamera.orbit
    var freeOrbit = false
    var showRegionOutlines = false
    var onRegionSelect: ((Int) -> Void)? = nil
    @State private var geometry: StudioDesignGeometry?
    @State private var failed = false

    var body: some View {
        Group {
            if let geometry {
                StudioModelSurface(model: .design(geometry, filamentColors, visibility), interactive: true,
                                   label: "3D design preview", previewPose: camera.pose,
                                   motion: StudioReelPreviewMotion(turnDuration: StudioReelMotion.turnDuration, freeOrbit: freeOrbit),
                                   showRegionOutlines: showRegionOutlines, onRegionSelect: onRegionSelect)
            } else if failed {
                ContentUnavailableView("Design mesh unavailable", systemImage: "cube.transparent")
                    .font(.caption)
            } else {
                ProgressView("Rendering design")
            }
        }
        .task(id: data) {
            let preview = await StudioGeometryWorker.shared.design(data)
            guard !Task.isCancelled else { return }
            if let preview { geometry = preview }
            failed = preview == nil
        }
    }
}

nonisolated struct StudioPrinterReel: Equatable, Sendable {
    let filamentHex: String
    let carrierHex: String?
}

struct StudioPrinterPreview: View {
    let origin: URL
    let model: String
    let accessory: String
    let loads: [String: StudioPrinterReel]
    var interactive = true
    @State private var assets: StudioPrinterAssets?
    @State private var failed: StudioPrinterRequest?

    private var request: StudioPrinterRequest {
        let feederName = accessory.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return StudioPrinterRequest(origin: origin, model: model, hasFeeder: ["ams-2-pro", "ams 2 pro"].contains(feederName))
    }

    var body: some View {
        let request = request
        Group {
            if let assets, assets.request == request {
                StudioModelSurface(model: .printer(assets, loads), interactive: interactive, label: "3D preview of \(model)")
            } else if request.assetName == nil || failed == request {
                ContentUnavailableView("Printer model unavailable", systemImage: "printer")
            } else {
                ProgressView("Loading printer model")
                    .controlSize(.small)
            }
        }
        .task(id: request) {
            guard let assetName = request.assetName else { return }
            do {
                let result = try await StudioGeometryWorker.shared.printerAssets(request, name: assetName)
                guard !Task.isCancelled else { return }
                assets = result
                failed = nil
            } catch {
                if !Task.isCancelled { failed = request }
            }
        }
    }
}

@MainActor
private struct StudioModelSurface: View {
    let model: StudioRenderModel
    let interactive: Bool
    let label: String
    var previewPose: SIMD3<Float>? = nil
    var motion = StudioReelPreviewMotion()
    var showRegionOutlines = false
    var onRegionSelect: ((Int) -> Void)? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var resetRequest = 0

    var body: some View {
        ZStack {
            GeometryReader { proxy in
                let width = min(proxy.size.width, proxy.size.height)
                Ellipse()
                    .fill(.black.opacity(0.19))
                    .frame(width: width * 0.45, height: width * 0.066)
                    .blur(radius: width * 0.035)
                    .position(x: proxy.size.width * 0.52, y: proxy.size.height * 0.81)
            }
            .accessibilityHidden(true)
            .allowsHitTesting(false)

            if let renderer = StudioMetalResources.shared {
                StudioMetalSurface(model: model, interactive: interactive, reduceMotion: reduceMotion,
                                   label: label, resources: renderer, previewPose: previewPose,
                                   motion: motion, active: scenePhase == .active, resetRequest: resetRequest,
                                   showRegionOutlines: showRegionOutlines, onRegionSelect: onRegionSelect)
                    .allowsHitTesting(interactive)
            } else {
                ContentUnavailableView("3D preview unavailable", systemImage: "cube")
                    .font(.caption)
            }
        }
        .clipped()
        .overlay(alignment: .topTrailing) {
            if interactive {
                Button {
                    resetRequest &+= 1
                } label: {
                    Image(systemName: "arrow.counterclockwise")
                        .font(.system(size: 15, weight: .semibold))
                        .frame(width: 44, height: 44)
                        .background(.regularMaterial, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Reset 3D view")
                .padding(8)
            }
        }
    }
}

private enum StudioRenderModel: Equatable {
    case stl(Data, String, [String])
    case design(StudioDesignGeometry, [Int: String], StudioDesignVisibility)
    case printer(StudioPrinterAssets, [String: StudioPrinterReel])
    case catalogSpool(StudioCatalogReel, String, String)

    var startingPose: SIMD2<Float> {
        switch self {
        case .catalogSpool: return [-0.58, -0.24]
        case .stl: return [-0.47, 0.32]
        case .design: return [-0.47, 0.32]
        case .printer: return [-0.44, 0.17]
        }
    }
}

@MainActor
private struct StudioMetalSurface: UIViewRepresentable {
    let model: StudioRenderModel
    let interactive: Bool
    let reduceMotion: Bool
    let label: String
    let resources: StudioMetalResources
    let previewPose: SIMD3<Float>?
    let motion: StudioReelPreviewMotion
    let active: Bool
    let resetRequest: Int
    let showRegionOutlines: Bool
    let onRegionSelect: ((Int) -> Void)?

    func makeUIView(context: Context) -> StudioMetalViewport {
        StudioMetalViewport(resources: resources)
    }

    func updateUIView(_ view: StudioMetalViewport, context: Context) {
        view.configure(model: model, interactive: interactive, reduceMotion: reduceMotion, label: label,
                       previewPose: previewPose, motion: motion, active: active, resetRequest: resetRequest,
                       showRegionOutlines: showRegionOutlines, onRegionSelect: onRegionSelect)
    }

    static func dismantleUIView(_ view: StudioMetalViewport, coordinator: ()) {
        view.releaseScene()
    }
}

@MainActor
private final class StudioMetalViewport: MTKView {
    private let resources: StudioMetalResources
    private var model: StudioRenderModel?
    private var sceneModel: StudioRenderModel?
    private var scene: [StudioDraw] = []
    private var showRegionOutlines = false
    private var hasRegionBoundaries = false
    private var regionTargets: StudioRegionTargets?
    private var pose: SIMD3<Float> = .zero
    private var zoom: Float = 1
    private var previewPose: SIMD3<Float>?
    private var interactive = false
    private var reduceMotion = false
    private var motion = StudioReelPreviewMotion()
    private var pendingReveal: StudioReelReveal?
    private var turn: StudioReelTurn?
    private var lastFrameTime: TimeInterval?
    private var velocity: SIMD2<Float> = .zero
    private var lastTranslation: CGPoint = .zero
    private var active = false
    private var resetRequest = 0
    private var sceneTask: Task<Void, Never>?
    private var regionPickTask: Task<Void, Never>?
    private var onRegionSelect: ((Int) -> Void)?
    private lazy var regionTap = UITapGestureRecognizer(target: self, action: #selector(pickRegion))
    private var isCoasting = false
    private lazy var modelAccessibilityActions = [
        accessibilityCommand(String(localized: "Rotate left")) { $0.rotate([-0.28, 0]) },
        accessibilityCommand(String(localized: "Rotate right")) { $0.rotate([0.28, 0]) },
        accessibilityCommand(String(localized: "Tilt up")) { $0.rotate([0, -0.21]) },
        accessibilityCommand(String(localized: "Tilt down")) { $0.rotate([0, 0.21]) },
        accessibilityCommand(String(localized: "Zoom in")) { $0.setZoom($0.zoom * 1.2) },
        accessibilityCommand(String(localized: "Zoom out")) { $0.setZoom($0.zoom / 1.2) },
    ]

    init(resources: StudioMetalResources) {
        self.resources = resources
        super.init(frame: .zero, device: resources.device)
        colorPixelFormat = .bgra8Unorm_srgb
        depthStencilPixelFormat = .depth32Float
        sampleCount = resources.samples
        clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        isOpaque = false
        layer.isOpaque = false
        backgroundColor = .clear
        preferredFramesPerSecond = 60
        enableSetNeedsDisplay = true
        isPaused = true
        autoResizeDrawable = false
        resources.register(self)
        let drag = UIPanGestureRecognizer(target: self, action: #selector(dragModel))
        drag.maximumNumberOfTouches = 1
        addGestureRecognizer(drag)
        addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinchModel)))
        regionTap.isEnabled = false
        addGestureRecognizer(regionTap)
    }

    required init(coder: NSCoder) { fatalError("StudioMetalViewport is created by SwiftUI") }

    func faceMapReady(_ id: String) {
        if scene.contains(where: { $0.faceMapID == id }) { setNeedsDisplay() }
    }

    func configure(model: StudioRenderModel, interactive: Bool, reduceMotion: Bool, label: String,
                   previewPose: SIMD3<Float>?, motion: StudioReelPreviewMotion, active: Bool,
                   resetRequest: Int, showRegionOutlines: Bool, onRegionSelect: ((Int) -> Void)?) {
        self.onRegionSelect = onRegionSelect
        regionTap.isEnabled = interactive && onRegionSelect != nil
        if !regionTap.isEnabled { regionPickTask?.cancel() }
        let previous = self.motion
        let now = CACurrentMediaTime()
        let motionPreferenceChanged = self.reduceMotion != reduceMotion
        let activityChanged = self.active != active
        let outlinesChanged = self.showRegionOutlines != showRegionOutlines
        self.showRegionOutlines = showRegionOutlines
        if !showRegionOutlines { regionTargets = nil }
        let interactionChanged = self.interactive != interactive
        self.active = active
        self.interactive = interactive
        if interactionChanged {
            resizeDrawable()
            accessibilityCustomActions = interactive ? modelAccessibilityActions : nil
        }
        self.reduceMotion = reduceMotion
        self.motion = motion
        isUserInteractionEnabled = interactive
        isAccessibilityElement = interactive
        accessibilityTraits = .image
        accessibilityLabel = label
        accessibilityHint = interactive ? String(localized: "Use accessibility actions to rotate and zoom.") : nil
        if reduceMotion || !interactive || motion.suspended || !active { stopCoasting() }
        let poseChanged = self.previewPose != previewPose
        if poseChanged, isCoasting { stopCoasting() }
        let modelChanged = self.model != model
        let revealChanged = previous.reveal?.id != motion.reveal?.id
        if revealChanged {
            if let turn { pose = turn.pose(at: now) }
            turn = nil
            pendingReveal = motion.reveal
            stopCoasting()
        }
        let defaultPose = SIMD3(model.startingPose.x, model.startingPose.y, 0)
        if self.model == nil || poseChanged {
            self.previewPose = previewPose
            let target = previewPose ?? defaultPose
            if !reduceMotion, let duration = motion.turnDuration, duration > 0, self.model != nil, !motion.suspended {
                if let turn { pose = turn.pose(at: now) }
                turn = StudioReelTurn(from: pose, to: target, start: now, duration: duration)
            } else {
                pose = target
                turn = nil
            }
        } else if let turn, reduceMotion || motion.suspended || (previous.turnDuration != nil && motion.turnDuration == nil) {
            pose = motion.suspended ? turn.pose(at: now) : turn.to
            self.turn = nil
        }
        if let zoom = motion.zoom, previous.zoom != motion.zoom { self.zoom = zoom }
        self.model = model
        if modelChanged { loadScene(for: model) }
        if self.resetRequest != resetRequest {
            self.resetRequest = resetRequest
            resetPose()
        }
        motion.reference?.update(pose: pose, zoom: zoom)
        updateDrawLoop()
        if modelChanged || poseChanged || revealChanged || motionPreferenceChanged || previous.zoom != motion.zoom
            || previous.suspended != motion.suspended || activityChanged || outlinesChanged {
            setNeedsDisplay()
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        resizeDrawable()
        updateDrawLoop()
        setNeedsDisplay()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        resizeDrawable()
        updateDrawLoop()
        setNeedsDisplay()
    }

    private func resizeDrawable() {
        let screenScale = window?.windowScene?.screen.scale ?? 2
        let scale = interactive ? screenScale : min(screenScale, 1.5)
        let pixels = CGSize(width: max(1, (bounds.width * scale).rounded()),
                            height: max(1, (bounds.height * scale).rounded()))
        if drawableSize != pixels { drawableSize = pixels }
    }

    func releaseScene() {
        active = false
        sceneTask?.cancel()
        sceneTask = nil
        regionPickTask?.cancel()
        regionPickTask = nil
        onRegionSelect = nil
        scene = []
        hasRegionBoundaries = false
        regionTargets = nil
        sceneModel = nil
        model = nil
        pendingReveal = nil
        turn = nil
        stopCoasting()
    }

    private func loadScene(for model: StudioRenderModel) {
        sceneTask?.cancel()
        sceneTask = nil
        if sceneModel == model { return }
        // Keep the current hero visible while its replacement is built off the main actor.
        let isReplacingDesign: Bool
        if case .design = model, case .design? = sceneModel { isReplacingDesign = true }
        else { isReplacingDesign = false }
        if motion.reveal == nil && !isReplacingDesign {
            scene = []
            hasRegionBoundaries = false
            regionTargets = nil
            sceneModel = nil
        }
        sceneTask = Task { [weak self, resources] in
            let draws = await resources.scene(for: model)
            guard !Task.isCancelled, let self, self.model == model else { return }
            scene = draws
            if let first = draws.first?.regionID {
                hasRegionBoundaries = draws.contains { $0.regionID != nil && $0.regionID != first }
            } else {
                hasRegionBoundaries = false
            }
            if !hasRegionBoundaries { regionTargets = nil }
            sceneModel = draws.isEmpty ? nil : model
            sceneTask = nil
            if draws.isEmpty { pendingReveal = nil }
            setNeedsDisplay()
        }
    }

    private func startReadyReveal(at time: TimeInterval) {
        guard let reveal = pendingReveal, let model, sceneModel == model, !scene.isEmpty else { return }
        pendingReveal = nil
        let target = previewPose ?? SIMD3(model.startingPose.x, model.startingPose.y, 0)
        zoom = motion.zoom ?? 1
        guard !reduceMotion, reveal.duration > 0 else {
            pose = target
            return
        }
        pose = reveal.from
        turn = StudioReelTurn(from: reveal.from, to: target, start: time, duration: reveal.duration)
    }

    @objc private func pickRegion(_ tap: UITapGestureRecognizer) {
        let point = tap.location(in: self)
        guard tap.state == .ended, onRegionSelect != nil, isVisibleForMotion,
              bounds.contains(point), drawableSize.width >= 1, drawableSize.height >= 1,
              let shownModel = sceneModel else { return }
        let x = Float((point.x - bounds.minX) / bounds.width) * 2 - 1
        let y = 1 - Float((point.y - bounds.minY) / bounds.height) * 2
        let width = Float(drawableSize.width)
        let height = Float(drawableSize.height)
        let transforms = resources.transforms(aspect: width / height, pose: pose, zoom: zoom)
        let draws = scene
        regionPickTask?.cancel()
        regionPickTask = Task { [weak self, resources] in
            let region = await resources.pickRegion(in: draws, transforms: transforms, point: [x, y], size: [width, height])
            guard let self, !Task.isCancelled, sceneModel == shownModel, let region else { return }
            onRegionSelect?(region)
        }
    }

    @objc private func dragModel(_ drag: UIPanGestureRecognizer) {
        guard interactive else { return }
        let translation = drag.translation(in: self)
        switch drag.state {
        case .began:
            beginInteraction()
            lastTranslation = .zero
            fallthrough
        case .changed:
            rotate([Float(translation.x - lastTranslation.x) * 0.012,
                    Float(translation.y - lastTranslation.y) * 0.010])
            lastTranslation = translation
        case .ended:
            guard !reduceMotion else { return }
            let speed = drag.velocity(in: self)
            velocity = simd_clamp([Float(speed.x) * 0.012, Float(speed.y) * 0.010],
                                  SIMD2(repeating: -3), SIMD2(repeating: 3))
            isCoasting = simd_length(velocity) > 0.2
            updateDrawLoop()
        case .cancelled, .failed:
            stopCoasting()
        default:
            break
        }
    }

    @objc private func pinchModel(_ pinch: UIPinchGestureRecognizer) {
        guard interactive else { return }
        if pinch.state == .began { beginInteraction() }
        if pinch.state == .began || pinch.state == .changed {
            setZoom(zoom * Float(pinch.scale))
            pinch.scale = 1
        }
    }

    private func accessibilityCommand(_ name: String, perform: @escaping (StudioMetalViewport) -> Void) -> UIAccessibilityCustomAction {
        UIAccessibilityCustomAction(name: name) { [weak self] _ in
            guard let self, interactive, active else { return false }
            beginInteraction()
            perform(self)
            return true
        }
    }

    private func beginInteraction() {
        motion.onInteraction?()
        pendingReveal = nil
        if let turn { pose = turn.pose(at: CACurrentMediaTime()) }
        turn = nil
        stopCoasting()
    }

    private func resetPose() {
        beginInteraction()
        let defaultPose = model?.startingPose ?? .zero
        pose = previewPose ?? SIMD3(defaultPose.x, defaultPose.y, 0)
        zoom = 1
        motion.reference?.update(pose: pose, zoom: zoom)
        setNeedsDisplay()
    }

    private func rotate(_ delta: SIMD2<Float>) {
        pose.x = (pose.x + delta.x).truncatingRemainder(dividingBy: 2 * .pi)
        if motion.freeOrbit {
            pose.y = (pose.y + delta.y).truncatingRemainder(dividingBy: 2 * .pi)
        } else {
            let pitchLimit = max(1.45, min(.pi / 2, abs(previewPose?.y ?? 0)))
            pose.y = min(pitchLimit, max(-pitchLimit, pose.y + delta.y))
        }
        motion.reference?.update(pose: pose, zoom: zoom)
        if !isCoasting { setNeedsDisplay() }
    }

    private func setZoom(_ next: Float) {
        zoom = min(2.35, max(0.65, next))
        motion.reference?.update(pose: pose, zoom: zoom)
        setNeedsDisplay()
    }

    private func stopCoasting() {
        isCoasting = false
        velocity = .zero
        updateDrawLoop()
    }

    private var isVisibleForMotion: Bool {
        guard active, !motion.suspended, let window, !bounds.isEmpty else { return false }
        var ancestor: UIView? = self
        while let view = ancestor {
            if view.isHidden || view.alpha < 0.001 { return false }
            ancestor = view.superview
        }
        return convert(bounds, to: window).intersects(window.bounds)
    }

    private func updateDrawLoop() {
        let animate = isVisibleForMotion && (isCoasting || turn != nil || (motion.hovering && !reduceMotion))
        if animate == isPaused {
            enableSetNeedsDisplay = !animate
            isPaused = !animate
        }
        if animate {
            preferredFramesPerSecond = max(60, window?.windowScene?.screen.maximumFramesPerSecond ?? 60)
            if lastFrameTime == nil { lastFrameTime = CACurrentMediaTime() }
        } else {
            lastFrameTime = nil
        }
    }

    override func draw(_ rect: CGRect) {
        guard isVisibleForMotion else {
            stopCoasting()
            return
        }
        guard drawableSize.width >= 1, drawableSize.height >= 1,
              let drawable = currentDrawable, let pass = currentRenderPassDescriptor,
              let command = resources.queue.makeCommandBuffer() else { return }
        let now = CACurrentMediaTime()
        startReadyReveal(at: now)
        let elapsed = Float(min(max(0, now - (lastFrameTime ?? now)), 0.040))
        if let turn {
            pose = turn.pose(at: now)
            if turn.finished(at: now) { self.turn = nil }
        } else if isCoasting {
            rotate(velocity * elapsed)
            velocity *= exp(-elapsed * 9)
            if simd_length(velocity) < 0.035 { stopCoasting() }
        } else if motion.hovering, !reduceMotion {
            pose.x = (pose.x + elapsed * (.pi / 12)).truncatingRemainder(dividingBy: 2 * .pi)
        }
        motion.reference?.update(pose: pose, zoom: zoom)
        lastFrameTime = now
        updateDrawLoop()
        let transforms = resources.transforms(aspect: Float(drawableSize.width / drawableSize.height), pose: pose, zoom: zoom)
        var mask: MTLTexture?
        if showRegionOutlines, hasRegionBoundaries, let outlines = resources.outlines {
            let width = drawable.texture.width, height = drawable.texture.height
            if regionTargets?.region.width != width || regionTargets?.region.height != height {
                regionTargets = StudioRegionTargets(device: resources.device, width: width, height: height)
            }
            if let regionTargets, outlines.encodeMask(scene, transforms: transforms, targets: regionTargets,
                                                      depth: resources.depth, in: command) {
                mask = regionTargets.region
            }
        }
        guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return }
        resources.encode(scene, in: encoder, transforms: transforms)
        if let mask, let outlines = resources.outlines {
            outlines.encodeComposite(mask, pixelRatio: Float(drawableSize.width / max(bounds.width, 1)), in: encoder)
        }
        encoder.endEncoding()
        command.present(drawable)
        command.commit()
    }
}

private nonisolated struct StudioVertex: Sendable {
    let position: SIMD4<Float>
    let normal: SIMD4<Float>

    init(_ p: SIMD3<Float>, _ n: SIMD3<Float>) {
        position = [p.x, p.y, p.z, 1]
        normal = [n.x, n.y, n.z, 0]
    }
}

private nonisolated struct StudioDesignGeometry: Equatable, Sendable {
    struct Group: Decodable, Sendable {
        let region: Int
        let filament: Int
        let offset: Int
        let count: Int
    }

    private struct Header: Decodable {
        let vertices: Int
        let groups: [Group]
    }

    let id = UUID()
    let vertices: [StudioVertex]
    let indices: [UInt32]
    let groups: [Group]

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }

    static func decode(_ data: Data) -> Self? {
        guard (8...64 * 1024 * 1024).contains(data.count) else { return nil }
        return data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            func word(_ offset: Int) -> UInt32 {
                UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self))
            }
            func vector(_ offset: Int) -> SIMD3<Float> {
                let x = Float(bitPattern: word(offset))
                let y = Float(bitPattern: word(offset + 4))
                let z = Float(bitPattern: word(offset + 8))
                // The host's vertical axis is Z. Rotate it to Metal's Y-up view.
                return [x, z, -y]
            }
            let length = Int(word(0))
            guard length > 0, length.isMultiple(of: 4), length <= 1024 * 1024, length <= data.count - 4,
                  let header = try? JSONDecoder().decode(Header.self, from: data.dropFirst(4).prefix(length)),
                  (3...1_200_000).contains(header.vertices), (1...2048).contains(header.groups.count) else { return nil }
            let verticesStart = 4 + length
            let indicesStart = verticesStart + header.vertices * 24
            guard indicesStart <= bytes.count else { return nil }
            var count = 0
            for part in header.groups {
                guard part.offset == count, part.count > 0, part.count.isMultiple(of: 3),
                      part.count <= 4_000_000 - count, (-2...95).contains(part.region), part.filament >= 0 else { return nil }
                count += part.count
            }
            guard bytes.count - indicesStart == count * 4 else { return nil }

            var low = SIMD3<Float>(repeating: .infinity)
            var high = -low
            for index in 0..<header.vertices {
                if index.isMultiple(of: 4096), Task.isCancelled { return nil }
                let position = vector(verticesStart + index * 24)
                guard position.x.isFinite, position.y.isFinite, position.z.isFinite,
                      max(abs(position.x), abs(position.y), abs(position.z)) < 1.0e6 else { return nil }
                low = simd_min(low, position)
                high = simd_max(high, position)
            }
            let extent = high - low
            let radius = max(max(extent.x, extent.y, extent.z) * 0.5, simd_length(extent) * 0.43)
            guard radius > 1e-6 else { return nil }
            let center = (high + low) / 2
            var vertices: [StudioVertex] = []
            vertices.reserveCapacity(header.vertices)
            for index in 0..<header.vertices {
                if index.isMultiple(of: 4096), Task.isCancelled { return nil }
                let offset = verticesStart + index * 24
                let normal = vector(offset + 12)
                let length = simd_length_squared(normal)
                guard length.isFinite else { return nil }
                let direction = length > 1e-12 ? simd_normalize(normal) : SIMD3<Float>(0, 1, 0)
                vertices.append(StudioVertex((vector(offset) - center) / radius, direction))
            }
            var indices: [UInt32] = []
            indices.reserveCapacity(count)
            for index in 0..<count {
                if index.isMultiple(of: 4096), Task.isCancelled { return nil }
                let vertex = word(indicesStart + index * 4)
                guard vertex < header.vertices else { return nil }
                indices.append(vertex)
            }
            return Self(vertices: vertices, indices: indices, groups: header.groups)
        }
    }
}

private struct StudioTransforms {
    let projection: simd_float4x4
    let rotation: simd_float4x4
}

private nonisolated struct StudioMaterial: Sendable {
    let color: SIMD4<Float>
    // roughness, surface kind, opacity, filament winding pitch
    let properties: SIMD4<Float>
    // Physical filament geometry, face map mode, opaque printed label, catalog shell.
    var catalog: SIMD4<Float>

    init(_ colorHex: String, roughness: Float, kind: Float = 0, opacity: Float = 1,
         pitch: Float = 0.0175, mounted: Bool = false, catalog: SIMD4<Float> = .zero) {
        let rgb = Self.linearColor(colorHex)
        color = [rgb.x, rgb.y, rgb.z, mounted ? 1 : 0]
        properties = [roughness, kind, opacity, pitch]
        self.catalog = catalog
    }

    func tinted(_ hex: String) -> Self {
        Self(linearRGB: Self.linearColor(hex), roughness: properties.x, metallic: color.w, opacity: properties.z)
    }

    private static func linearColor(_ colorHex: String) -> SIMD3<Float> {
        let stripped = colorHex.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        let value = stripped.count == 6 ? UInt32(stripped, radix: 16) ?? 0x888B90 : 0x888B90
        func linear(_ n: UInt32) -> Float {
            let srgb = Float(n & 255) / 255
            return srgb <= 0.04045 ? srgb / 12.92 : pow((srgb + 0.055) / 1.055, 2.4)
        }
        return [linear(value >> 16), linear(value >> 8), linear(value)]
    }

    init(linearRGB: SIMD3<Float>, roughness: Float, metallic: Float, opacity: Float) {
        color = [linearRGB.x, linearRGB.y, linearRGB.z, metallic]
        properties = [roughness, 0, opacity, 0]
        catalog = .zero
    }

    init(mixing first: StudioMaterial, with second: StudioMaterial, share: Float, roughness: Float) {
        color = first.color * (1 - share) + second.color * share
        properties = [roughness, 0, 1, 0]
        catalog = .zero
    }
}

private struct StudioGPUBuffer {
    let vertices: MTLBuffer
    let count: Int
}

private struct StudioDraw {
    let mesh: StudioGPUBuffer
    let material: StudioMaterial
    var faceMapID: String? = nil
    var indices: StudioDrawIndices? = nil
    var regionID: UInt32? = nil

    func encodeGeometry(in encoder: MTLRenderCommandEncoder) {
        encoder.setVertexBuffer(mesh.vertices, offset: 0, index: 0)
        if let indices {
            encoder.drawIndexedPrimitives(type: .triangle, indexCount: indices.count, indexType: .uint32,
                                          indexBuffer: indices.buffer, indexBufferOffset: indices.offset)
        } else {
            encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: mesh.count)
        }
    }
}

private struct StudioRegionTargets {
    let region: MTLTexture
    let depth: MTLTexture

    init?(device: MTLDevice, width: Int, height: Int, readback: Bool = false) {
        let description = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r16Uint, width: width, height: height,
                                                                    mipmapped: false)
        description.storageMode = readback ? .shared : .private
        description.usage = [.renderTarget, .shaderRead]
        guard let region = device.makeTexture(descriptor: description) else { return nil }
        description.pixelFormat = .depth32Float
        description.storageMode = .private
        description.usage = .renderTarget
        guard let depth = device.makeTexture(descriptor: description) else { return nil }
        self.region = region
        self.depth = depth
    }
}

private struct StudioRegionOutlines {
    let maskPipeline: MTLRenderPipelineState
    let overlayPipeline: MTLRenderPipelineState

    init(device: MTLDevice, library: MTLLibrary, samples: Int) throws {
        let description = MTLRenderPipelineDescriptor()
        description.colorAttachments[0].pixelFormat = .r16Uint
        description.depthAttachmentPixelFormat = .depth32Float
        description.vertexFunction = library.makeFunction(name: "studio_region_vertex")
        description.fragmentFunction = library.makeFunction(name: "studio_region_fragment")
        maskPipeline = try device.makeRenderPipelineState(descriptor: description)

        description.rasterSampleCount = samples
        description.colorAttachments[0].pixelFormat = .bgra8Unorm_srgb
        description.colorAttachments[0].isBlendingEnabled = true
        description.colorAttachments[0].sourceRGBBlendFactor = .sourceAlpha
        description.colorAttachments[0].destinationRGBBlendFactor = .oneMinusSourceAlpha
        description.colorAttachments[0].sourceAlphaBlendFactor = .one
        description.colorAttachments[0].destinationAlphaBlendFactor = .oneMinusSourceAlpha
        description.vertexFunction = library.makeFunction(name: "studio_region_overlay_vertex")
        description.fragmentFunction = library.makeFunction(name: "studio_region_overlay_fragment")
        overlayPipeline = try device.makeRenderPipelineState(descriptor: description)
    }

    func encodeMask(_ draws: [StudioDraw], transforms: StudioTransforms, targets: StudioRegionTargets,
                    depth: MTLDepthStencilState, in command: MTLCommandBuffer) -> Bool {
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = targets.region
        pass.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.depthAttachment.texture = targets.depth
        pass.depthAttachment.clearDepth = 1
        pass.depthAttachment.loadAction = .clear
        guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return false }
        encoder.setRenderPipelineState(maskPipeline)
        encoder.setDepthStencilState(depth)
        var transforms = transforms
        encoder.setVertexBytes(&transforms, length: MemoryLayout<StudioTransforms>.stride, index: 1)
        for draw in draws {
            guard var id = draw.regionID else { continue }
            encoder.setFragmentBytes(&id, length: MemoryLayout<UInt32>.size, index: 0)
            draw.encodeGeometry(in: encoder)
        }
        encoder.endEncoding()
        return true
    }

    func encodeComposite(_ mask: MTLTexture, pixelRatio: Float, in encoder: MTLRenderCommandEncoder) {
        var pixelRatio = pixelRatio
        encoder.setRenderPipelineState(overlayPipeline)
        encoder.setDepthStencilState(nil)
        encoder.setCullMode(.none)
        encoder.setFragmentTexture(mask, index: 0)
        encoder.setFragmentBytes(&pixelRatio, length: MemoryLayout<Float>.size, index: 0)
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    }
}

private struct StudioDrawIndices {
    let buffer: MTLBuffer
    let count: Int
    let offset: Int
}

// MetalKit has finished uploading this texture before handing it to the callback.
// It is sampled read-only by Metal after transfer to the main-actor cache.
private nonisolated struct StudioLoadedFaceMap: @unchecked Sendable {
    let texture: MTLTexture
}

private struct StudioPrinterDraw {
    let node: String
    let surface: String
    let draw: StudioDraw
}

@MainActor
private final class StudioMetalResources {
    static let shared = StudioMetalResources()
    let device: MTLDevice
    let queue: MTLCommandQueue
    let depth: MTLDepthStencilState
    let transparentDepth: MTLDepthStencilState
    let pipeline: MTLRenderPipelineState
    let samples: Int
    let whiteMap: MTLTexture
    let outlines: StudioRegionOutlines?
    private var catalogMeshes: [StudioCatalogReel: [(Int, StudioGPUBuffer)]] = [:]
    private var catalogMeshBytes = 0
    private let catalogMeshBudget = 48 * 1024 * 1024
    private var thumbnails: [StudioSpoolThumbnailKey: CGImage] = [:]
    private var faceMaps: [String: MTLTexture] = [:]
    private var pendingFaceMaps: Set<String> = []
    private var unavailableFaceMaps: Set<String> = []
    private var faceMapWaiters: [String: [CheckedContinuation<Void, Never>]] = [:]
    private let viewports = NSHashTable<StudioMetalViewport>.weakObjects()
    private var printerMeshes: [StudioPrinterAssets: [StudioPrinterDraw]] = [:]
    private var designMesh: (id: UUID, vertices: StudioGPUBuffer, indices: MTLBuffer)?

    init?() {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
        let samples = device.supportsTextureSampleCount(4) ? 4 : 1
        let map = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm_srgb, width: 1, height: 1, mipmapped: false)
        guard let whiteMap = device.makeTexture(descriptor: map) else { return nil }
        var pixel: UInt32 = 0xffffffff
        whiteMap.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: &pixel, bytesPerRow: 4)
        let pipeline = MTLRenderPipelineDescriptor()
        pipeline.rasterSampleCount = samples
        pipeline.depthAttachmentPixelFormat = .depth32Float
        let color = pipeline.colorAttachments[0]!
        color.pixelFormat = .bgra8Unorm_srgb
        color.isBlendingEnabled = true
        color.sourceRGBBlendFactor = .sourceAlpha
        color.destinationRGBBlendFactor = .oneMinusSourceAlpha
        color.sourceAlphaBlendFactor = .one
        color.destinationAlphaBlendFactor = .oneMinusSourceAlpha
        let depth = MTLDepthStencilDescriptor()
        depth.depthCompareFunction = .less
        depth.isDepthWriteEnabled = true
        let transparent = MTLDepthStencilDescriptor()
        transparent.depthCompareFunction = .lessEqual
        guard let opaqueDepth = device.makeDepthStencilState(descriptor: depth),
              let transparentDepth = device.makeDepthStencilState(descriptor: transparent) else { return nil }
        do {
            let library = try device.makeLibrary(source: Self.shader, options: nil)
            pipeline.vertexFunction = library.makeFunction(name: "studio_vertex")
            pipeline.fragmentFunction = library.makeFunction(name: "studio_fragment")
            self.pipeline = try device.makeRenderPipelineState(descriptor: pipeline)
            self.outlines = try? StudioRegionOutlines(device: device, library: library, samples: samples)
        } catch {
            NSLog("Lab Studio Metal pipeline unavailable: %@", String(describing: error))
            return nil
        }
        self.device = device
        self.queue = queue
        self.depth = opaqueDepth
        self.transparentDepth = transparentDepth
        self.samples = samples
        self.whiteMap = whiteMap
    }

    func transforms(aspect: Float, pose: SIMD3<Float>, zoom: Float) -> StudioTransforms {
        let yaw = simd_quatf(angle: pose.x, axis: [0, 1, 0])
        let pitch = simd_quatf(angle: pose.y, axis: [1, 0, 0])
        let roll = simd_quatf(angle: -pose.z, axis: [0, 0, 1])
        let rotation = simd_float4x4(roll * pitch * yaw)
        let distance: Float = 4.8
        let tangent: Float = 0.29 / zoom
        let near: Float = 0.1
        let far: Float = 20
        let projectionDepth = far / (far - near)
        let projection = simd_float4x4(columns: (
            [1 / (tangent * max(aspect, 1)), 0, 0, 0],
            [0, 1 / (tangent * max(1 / aspect, 1)), 0, 0],
            [0, 0, -projectionDepth, -1],
            [0, 0, distance * projectionDepth - near * projectionDepth, distance]
        ))
        return StudioTransforms(projection: projection * rotation, rotation: rotation)
    }

    func encode(_ draws: [StudioDraw], in encoder: MTLRenderCommandEncoder, aspect: Float, pose: SIMD3<Float>, zoom: Float) {
        encode(draws, in: encoder, transforms: transforms(aspect: aspect, pose: pose, zoom: zoom))
    }

    func encode(_ draws: [StudioDraw], in encoder: MTLRenderCommandEncoder, transforms: StudioTransforms) {
        var transforms = transforms
        encoder.setRenderPipelineState(pipeline)
        encoder.setVertexBytes(&transforms, length: MemoryLayout<StudioTransforms>.stride, index: 1)
        for draw in draws {
            var material = draw.material
            let transparent = material.properties.z < 1
            encoder.setDepthStencilState(transparent ? transparentDepth : depth)
            encoder.setCullMode(transparent && material.catalog.w == 0 ? .back : .none)
            let face = draw.faceMapID.flatMap { faceMap(for: $0) }
            if face == nil {
                material.catalog.y = 0
                material.catalog.z = 0
            }
            encoder.setFragmentTexture(face ?? whiteMap, index: 0)
            encoder.setFragmentBytes(&material, length: MemoryLayout<StudioMaterial>.stride, index: 0)
            draw.encodeGeometry(in: encoder)
        }
    }

    func pickRegion(in draws: [StudioDraw], transforms: StudioTransforms,
                    point: SIMD2<Float>, size: SIMD2<Float>) async -> Int? {
        guard let outlines,
              let target = StudioRegionTargets(device: device, width: 1, height: 1, readback: true),
              let command = queue.makeCommandBuffer() else { return nil }
        // The tap becomes the center of a one-pixel render using the same geometry and depth test.
        let crop = simd_float4x4(columns: (
            [size.x, 0, 0, 0],
            [0, size.y, 0, 0],
            [0, 0, 1, 0],
            [-point.x * size.x, -point.y * size.y, 0, 1]
        ))
        let sample = StudioTransforms(projection: crop * transforms.projection, rotation: transforms.rotation)
        guard outlines.encodeMask(draws, transforms: sample, targets: target, depth: depth, in: command) else { return nil }
        let completed = await withCheckedContinuation { continuation in
            command.addCompletedHandler { continuation.resume(returning: $0.status == .completed) }
            command.commit()
        }
        guard completed, !Task.isCancelled else { return nil }
        var encoded: UInt16 = 0
        target.region.getBytes(&encoded, bytesPerRow: MemoryLayout<UInt16>.size,
                               from: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0)
        // Zero is the background. IDs 1 and 2 are the front and back chip inlays.
        return encoded >= 3 ? Int(encoded) - 3 : nil
    }

    func thumbnail(for key: StudioSpoolThumbnailKey) async -> CGImage? {
        if let cached = thumbnails[key] { return cached }
        let draws = await catalogScene(key.reel, color: key.color, finish: key.finish)
        guard !draws.isEmpty, !Task.isCancelled else { return nil }
        if let faceMapID = draws.compactMap(\.faceMapID).first {
            _ = faceMap(for: faceMapID)
            if pendingFaceMaps.contains(faceMapID) {
                await withCheckedContinuation { faceMapWaiters[faceMapID, default: []].append($0) }
            }
        }
        if let cached = thumbnails[key] { return cached }
        guard !Task.isCancelled,
              let image = await rasterizeThumbnail(draws, roll: key.roll) else { return nil }
        if thumbnails.count >= 48, let first = thumbnails.keys.first { thumbnails.removeValue(forKey: first) }
        thumbnails[key] = image
        return image
    }

    private func rasterizeThumbnail(_ draws: [StudioDraw], roll: Float) async -> CGImage? {
        let size = 144
        func descriptor(_ format: MTLPixelFormat, samples: Int, storage: MTLStorageMode) -> MTLTextureDescriptor {
            let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: size, height: size, mipmapped: false)
            descriptor.usage = .renderTarget
            descriptor.storageMode = storage
            if samples > 1 {
                descriptor.textureType = .type2DMultisample
                descriptor.sampleCount = samples
            }
            return descriptor
        }
        guard let raster = device.makeTexture(descriptor: descriptor(.bgra8Unorm_srgb, samples: 1, storage: .shared)),
              let depthBuffer = device.makeTexture(descriptor: descriptor(.depth32Float, samples: samples, storage: .private)),
              let command = queue.makeCommandBuffer() else { return nil }
        let pass = MTLRenderPassDescriptor()
        let color = pass.colorAttachments[0]!
        if samples > 1 {
            guard let multisample = device.makeTexture(descriptor: descriptor(.bgra8Unorm_srgb, samples: samples, storage: .private)) else { return nil }
            color.texture = multisample
            color.resolveTexture = raster
            color.storeAction = .multisampleResolve
        } else {
            color.texture = raster
            color.storeAction = .store
        }
        color.loadAction = .clear
        color.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
        pass.depthAttachment.texture = depthBuffer
        pass.depthAttachment.loadAction = .clear
        pass.depthAttachment.clearDepth = 1
        guard let encoder = command.makeRenderCommandEncoder(descriptor: pass) else { return nil }
        encode(draws, in: encoder, aspect: 1, pose: [-1.22, -0.09, roll], zoom: 1.07)
        encoder.endEncoding()
        let completed = await withCheckedContinuation { continuation in
            command.addCompletedHandler { continuation.resume(returning: $0.status == .completed) }
            command.commit()
        }
        guard completed, !Task.isCancelled else { return nil }
        let rowBytes = size * 4
        var data = Data(count: size * rowBytes)
        data.withUnsafeMutableBytes { bytes in
            guard let address = bytes.baseAddress else { return }
            raster.getBytes(address, bytesPerRow: rowBytes, from: MTLRegionMake2D(0, 0, size, size), mipmapLevel: 0)
        }
        guard let provider = CGDataProvider(data: data as CFData),
              let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let bitmap = CGBitmapInfo.byteOrder32Little.union(CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue))
        return CGImage(width: size, height: size, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: rowBytes,
                       space: colorSpace, bitmapInfo: bitmap, provider: provider, decode: nil,
                       shouldInterpolate: true, intent: .defaultIntent)
    }

    private func catalogScene(_ reel: StudioCatalogReel, color: String, finish: String) async -> [StudioDraw] {
        let groups: [(Int, StudioGPUBuffer)]
        if let existing = catalogMeshes[reel] {
            groups = existing
        } else {
            let slices = await StudioGeometryWorker.shared.catalog(reel)
            guard !Task.isCancelled else { return [] }
            if let existing = catalogMeshes[reel] {
                groups = existing
            } else {
                groups = slices.enumerated().compactMap { index, vertices in
                    buffer(vertices).map { (index, $0) }
                }
                let bytes = groups.reduce(0) { $0 + $1.1.vertices.length }
                if bytes <= catalogMeshBudget {
                    while catalogMeshBytes + bytes > catalogMeshBudget, let key = catalogMeshes.keys.first {
                        guard let removed = catalogMeshes.removeValue(forKey: key) else { break }
                        catalogMeshBytes -= removed.reduce(0) { $0 + $1.1.vertices.length }
                    }
                    catalogMeshes[reel] = groups
                    catalogMeshBytes += bytes
                }
            }
        }

        let appearance = reel.profile.appearance
        let mounted = appearance.face != "unverified" && ["spool", "unspecified"].contains(reel.profile.format)
        let paper = appearance.face.hasSuffix("card")
        let clear = appearance.transparent == true || appearance.face == "ele-clear"
        let frosted = appearance.transparent == true && appearance.face == "perforated"
        let shellOpacity: Float = clear ? (frosted ? 0.58 : 0.16) : 1
        let tone = appearance.tone ?? "#414044"
        let (roughness, kind) = Self.filamentFinish(finish)
        let materials = groups.map { tag, mesh -> StudioDraw in
            let material: StudioMaterial
            switch tag {
            case 1, 2:
                material = StudioMaterial(color, roughness: roughness, kind: kind, pitch: reel.pitch,
                                          mounted: mounted, catalog: [tag == 1 ? 1 : 0, 0, 0, 0])
            case 4:
                material = StudioMaterial(tone, roughness: paper ? 0.83 : 0.40, kind: paper ? 2 : 0)
            case 5:
                let mapMode: Float = appearance.ink != nil && appearance.fullLabel != true ? 2 : 1
                material = StudioMaterial(tone, roughness: paper ? 0.83 : 0.40, kind: paper ? 2 : 0,
                                          opacity: shellOpacity, catalog: [0, mapMode, appearance.fullLabel == true ? 1 : 0, 1])
            case 6:
                material = StudioMaterial("#997857", roughness: 0.84, kind: 2)
            case 7:
                material = StudioMaterial(mixing: StudioMaterial(color, roughness: 0.46),
                                          with: StudioMaterial(appearance.band ?? "#dedcd0", roughness: 0.22), share: 0.75, roughness: 0.22)
            default:
                material = StudioMaterial(tone, roughness: 0.40, opacity: shellOpacity, catalog: [0, 0, 0, 1])
            }
            return StudioDraw(mesh: mesh, material: material, faceMapID: tag == 5 ? reel.profile.id : nil)
        }
        return materials.filter { $0.material.properties.z >= 1 } + materials.filter { $0.material.properties.z < 1 }
    }

    func register(_ viewport: StudioMetalViewport) { viewports.add(viewport) }

    func faceMap(for id: String) -> MTLTexture? {
        if let texture = faceMaps[id] { return texture }
        guard !pendingFaceMaps.contains(id), !unavailableFaceMaps.contains(id), !id.isEmpty,
              id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else {
            return nil
        }
        let url = Bundle.main.url(forResource: id, withExtension: "png", subdirectory: "ReelFaces")
            ?? Bundle.main.url(forResource: id, withExtension: "png")
        guard let url else {
            unavailableFaceMaps.insert(id)
            return nil
        }
        pendingFaceMaps.insert(id)
        let loader = MTKTextureLoader(device: device)
        loader.newTexture(URL: url, options: [.SRGB: true, .generateMipmaps: true,
                                                .origin: MTKTextureLoader.Origin.topLeft]) { [weak self] texture, _ in
            let loaded = texture.map(StudioLoadedFaceMap.init(texture:))
            Task { @MainActor in
                guard let self else { return }
                self.pendingFaceMaps.remove(id)
                defer {
                    for waiter in self.faceMapWaiters.removeValue(forKey: id) ?? [] { waiter.resume() }
                }
                guard let loaded else {
                    self.unavailableFaceMaps.insert(id)
                    return
                }
                if self.faceMaps.count >= 20, let first = self.faceMaps.keys.first { self.faceMaps.removeValue(forKey: first) }
                self.faceMaps[id] = loaded.texture
                for viewport in self.viewports.allObjects { viewport.faceMapReady(id) }
            }
        }
        return nil
    }

    private static func filamentFinish(_ value: String) -> (Float, Float) {
        let finish = value.lowercased()
        if finish.contains("silk") { return (0.24, 1.1) }
        if finish.contains("translucent") || finish.contains("transparent") || finish.contains("clear") { return (0.23, 1.2) }
        if finish.contains("sparkle") || finish.contains("glitter") || finish.contains("galaxy") { return (0.41, 1.3) }
        if finish.contains("carbon") || finish.contains("-cf") || finish.contains("composite") { return (0.78, 1.4) }
        if finish.contains("gloss") || finish.contains("metal") { return (0.30, 1) }
        if finish.contains("matte") { return (0.71, 1) }
        return (0.46, 1)
    }

    func scene(for model: StudioRenderModel) async -> [StudioDraw] {
        switch model {
        case let .catalogSpool(reel, color, finish):
            return await catalogScene(reel, color: color, finish: finish)
        case let .stl(data, color, parts):
            let slices = await StudioGeometryWorker.shared.stl(data)
            guard !Task.isCancelled else { return [] }
            return slices.sorted(by: { $0.key < $1.key }).compactMap { part, vertices in
                guard let mesh = buffer(vertices) else { return nil }
                // The preview protocol assigns 0 to the body and positive IDs to indexed parts.
                let partColor: String = if parts.indices.contains(part - 1) { parts[part - 1] } else { color }
                return StudioDraw(mesh: mesh, material: StudioMaterial(partColor, roughness: 0.56, kind: 3))
            }
        case let .design(geometry, colors, visibility):
            return designScene(geometry, colors: colors, visibility: visibility)
        case let .printer(assets, loads):
            if printerMeshes[assets] == nil {
                let parts = await StudioGeometryWorker.shared.printer(assets)
                guard !Task.isCancelled else { return [] }
                if printerMeshes[assets] == nil {
                    if printerMeshes.count >= 4, let first = printerMeshes.keys.first {
                        printerMeshes.removeValue(forKey: first)
                    }
                    printerMeshes[assets] = parts.compactMap { part in
                        guard let mesh = buffer(part.vertices) else { return nil }
                        return StudioPrinterDraw(node: part.node, surface: part.surface,
                                                 draw: StudioDraw(mesh: mesh, material: part.material))
                    }
                }
            }
            let visible = printerMeshes[assets]?.compactMap { piece -> StudioDraw? in
                if piece.node == "Printer" || piece.node == "AMS 2 Pro" { return piece.draw }
                guard let load = loads[piece.node] else { return nil }
                let shade: String? = switch piece.surface {
                case "Filament": load.filamentHex
                case "Carrier": load.carrierHex
                default: nil
                }
                guard let shade, !shade.isEmpty else { return piece.draw }
                return StudioDraw(mesh: piece.draw.mesh, material: piece.draw.material.tinted(shade))
            } ?? []
            return visible.filter { $0.material.properties.z >= 1 } + visible.filter { $0.material.properties.z < 1 }
        }
    }

    private func designScene(_ geometry: StudioDesignGeometry, colors: [Int: String],
                             visibility: StudioDesignVisibility) -> [StudioDraw] {
        if designMesh?.id != geometry.id {
            guard let vertices = buffer(geometry.vertices), let indices = geometry.indices.withUnsafeBytes({ bytes -> MTLBuffer? in
                guard let base = bytes.baseAddress else { return nil }
                return device.makeBuffer(bytes: base, length: bytes.count, options: .storageModeShared)
            }) else { return [] }
            designMesh = (geometry.id, vertices, indices)
        }
        guard let designMesh else { return [] }
        return geometry.groups.compactMap { group in
            if case .isolate(let selected) = visibility, group.region != selected { return nil }
            let physical = StudioMaterial(colors[group.filament] ?? "#C4C0B8", roughness: 0.56, kind: 3)
            let material: StudioMaterial = if case .highlight(let selected) = visibility, group.region != selected {
                StudioMaterial(mixing: physical, with: StudioMaterial("#888C83", roughness: 0.68),
                               share: 0.68, roughness: 0.68)
            } else { physical }
            return StudioDraw(mesh: designMesh.vertices, material: material,
                              indices: StudioDrawIndices(buffer: designMesh.indices, count: group.count,
                                                        offset: group.offset * MemoryLayout<UInt32>.stride),
                              regionID: UInt32(group.region + 3))
        }
    }

    private func buffer(_ vertices: [StudioVertex]) -> StudioGPUBuffer? {
        guard !vertices.isEmpty else { return nil }
        return vertices.withUnsafeBytes { bytes in
            guard let base = bytes.baseAddress,
                  let buffer = device.makeBuffer(bytes: base, length: bytes.count, options: .storageModeShared) else { return nil }
            return StudioGPUBuffer(vertices: buffer, count: vertices.count)
        }
    }
}

private nonisolated enum StudioGeometry {
    // Fallback geometry for a loose sample when the bundled generator cannot load.
    static func looseCoil(pitch: Float) -> [StudioVertex] {
        let tau = Float.pi * 2
        func vertex(_ t: Float, _ axis: Float) -> StudioVertex {
            let turn = t * tau * 6.4
            let strandRadius = pitch * 0.5
            let radius = 0.91 + 0.037 * sin(t * tau * 2.3) + strandRadius * cos(axis)
            let u = cos(turn)
            let v = sin(turn)
            let z = 0.08 * (t * 2 - 1) + 0.025 * sin(turn + 0.3) + strandRadius * sin(axis)
            return StudioVertex([radius * u, radius * v, z], [cos(axis) * u, cos(axis) * v, sin(axis)])
        }
        var vertices: [StudioVertex] = []
        vertices.reserveCapacity(18_000)
        for turn in 0 ..< 500 {
            let t = Float(turn) / 500
            let u = Float(turn + 1) / 500
            for side in 0 ..< 6 {
                let a = Float(side) * tau / 6
                let b = Float(side + 1) * tau / 6
                let p = vertex(t, a)
                let q = vertex(u, a)
                let r = vertex(u, b)
                let s = vertex(t, b)
                vertices += [p, q, r, p, r, s]
            }
        }
        return vertices
    }

    static func stl(_ data: Data) -> [Int: [StudioVertex]] {
        guard data.count >= 84 else { return [:] }
        return data.withUnsafeBytes { bytes in
            let count = Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: 80, as: UInt32.self)))
            guard count > 0, count <= 650_000, count == (bytes.count - 84) / 50,
                  (bytes.count - 84).isMultiple(of: 50) else { return [:] }
            var low = SIMD3<Float>(repeating: .infinity)
            var high = SIMD3<Float>(repeating: -.infinity)
            func vector(_ offset: Int) -> SIMD3<Float> {
                let x = Float(bitPattern: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self)))
                let y = Float(bitPattern: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset + 4, as: UInt32.self)))
                let z = Float(bitPattern: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset + 8, as: UInt32.self)))
                return [x, y, z]
            }
            func face(_ offset: Int) -> (SIMD3<Float>, SIMD3<Float>, SIMD3<Float>) {
                (vector(offset + 12), vector(offset + 24), vector(offset + 36))
            }
            for index in 0 ..< count {
                let (a, b, c) = face(84 + index * 50)
                for p in [a, b, c] {
                    guard p.x.isFinite, p.y.isFinite, p.z.isFinite,
                          max(abs(p.x), abs(p.y), abs(p.z)) < 1.0e8 else { return [:] }
                    low = simd_min(low, p)
                    high = simd_max(high, p)
                }
            }
            let extent = high - low
            let longest = max(extent.x, extent.y, extent.z)
            guard longest > 1.0e-6 else { return [:] }
            let center = (high + low) / 2
            let radius = max(longest / 2, simd_length(extent) * 0.43)
            var groups: [Int: [StudioVertex]] = [:]
            for index in 0 ..< count {
                let offset = 84 + index * 50
                let (a, b, c) = face(offset)
                let cross = simd_cross(b - a, c - a)
                let area = simd_length_squared(cross)
                guard area > 1.0e-16, area.isFinite else { continue }
                // Unrecognized attribute codes come from ordinary STL editors. Render those as body.
                let tag = Int(UInt16(littleEndian: bytes.loadUnaligned(fromByteOffset: offset + 48, as: UInt16.self)))
                let part = tag <= 64 ? tag : 0
                let supplied = vector(offset)
                let suppliedLength = simd_length_squared(supplied)
                let normal = suppliedLength > 1e-12 && suppliedLength.isFinite ? simd_normalize(supplied) : simd_normalize(cross)
                groups[part, default: []].append(StudioVertex((a - center) / radius, normal))
                groups[part, default: []].append(StudioVertex((b - center) / radius, normal))
                groups[part, default: []].append(StudioVertex((c - center) / radius, normal))
            }
            return groups
        }
    }
}

private extension StudioMetalResources {
    static let shader = """
    #include <metal_stdlib>
    using namespace metal;

    struct Vertex { float4 position; float4 normal; };
    struct Transforms { float4x4 projection; float4x4 rotation; };
    struct Material { float4 color; float4 properties; float4 catalog; };
    struct Raster {
        float4 clip [[position]];
        float3 position;
        float3 normal;
        float3 world;
        float3 axisX;
        float3 axisY;
        float3 axisZ;
    };

    vertex Raster studio_vertex(uint index [[vertex_id]], device const Vertex *mesh [[buffer(0)]],
                                constant Transforms &t [[buffer(1)]]) {
        Vertex sample = mesh[index];
        Raster out;
        out.clip = t.projection * sample.position;
        out.position = sample.position.xyz;
        out.normal = sample.normal.xyz;
        out.world = (t.rotation * sample.position).xyz;
        out.axisX = t.rotation[0].xyz;
        out.axisY = t.rotation[1].xyz;
        out.axisZ = t.rotation[2].xyz;
        return out;
    }

    vertex float4 studio_region_vertex(uint index [[vertex_id]], device const Vertex *mesh [[buffer(0)]],
                                       constant Transforms &t [[buffer(1)]]) {
        return t.projection * mesh[index].position;
    }

    fragment uint studio_region_fragment(constant uint &region [[buffer(0)]]) {
        return region;
    }

    vertex float4 studio_region_overlay_vertex(uint index [[vertex_id]]) {
        return index == 0 ? float4(-1, -1, 0, 1) :
               index == 1 ? float4(3, -1, 0, 1) : float4(-1, 3, 0, 1);
    }

    fragment float4 studio_region_overlay_fragment(float4 p [[position]], texture2d<uint, access::read> mask [[texture(0)]],
                                                    constant float &pixelRatio [[buffer(0)]]) {
        int2 limit = int2(mask.get_width(), mask.get_height()) - 1;
        int2 at = int2(p.xy);
        uint region = mask.read(uint2(at)).r;
        if (region == 0) discard_fragment();
        int stride = max(1, int(round(pixelRatio)));
        const int2 offsets[] = {int2(stride, 0), int2(-stride, 0), int2(0, stride), int2(0, -stride)};
        for (uint i = 0; i < 4; i++) {
            uint adjacent = mask.read(uint2(clamp(at + offsets[i], int2(0), limit))).r;
            if (adjacent != 0 && adjacent != region) {
                // Metal's pixel origin is top-left; the browser's is bottom-left.
                float dashAt = (p.x - 0.37 * (float(mask.get_height()) - p.y)) / max(1.0, pixelRatio);
                float dash = step(6.0, fmod(fmod(dashAt, 10.0) + 10.0, 10.0));
                return float4(float3(mix(0.9331, 0.0072, dash)), 0.85);
            }
        }
        discard_fragment();
        return float4(0);
    }

    float hash21(float2 point) {
        float3 p = fract(float3(point.xyx) * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
    }

    float fiber_noise(float2 p) {
        float2 cell = floor(p);
        float2 f = fract(p);
        float2 ease = f * f * (3.0 - 2.0 * f);
        float low = mix(hash21(cell), hash21(cell + float2(1, 0)), ease.x);
        float high = mix(hash21(cell + float2(0, 1)), hash21(cell + 1.0), ease.x);
        return mix(low, high, ease.y);
    }

    float softbox(float3 reflected, float3 direction, float roughness, float stretch) {
        float3 up = normalize(float3(0.12, 1.0, 0.03) - direction * dot(float3(0.12, 1.0, 0.03), direction));
        float3 side = normalize(cross(up, direction));
        float spread = 0.16 + roughness * roughness * 1.65;
        float x = dot(reflected, side) / spread;
        float y = dot(reflected, up) / (spread * stretch);
        return exp(-(x * x + y * y) * 1.8) * smoothstep(0.0, 0.35, dot(reflected, direction));
    }

    fragment float4 studio_fragment(Raster in [[stage_in]], constant Material &m [[buffer(0)]],
                                    texture2d<float> faceMap [[texture(0)]]) {
        float3 n = normalize(in.normal);
        float3 base = m.color.rgb;
        float roughness = m.properties.x;
        float radius = length(in.position.xy);
        float theta = atan2(in.position.y, in.position.x);
        float3 radial = float3(in.position.xy / max(radius, 0.001), 0);
        if (m.catalog.y > 0.0 && (m.catalog.y < 1.5 || in.position.z >= 0.0)) {
            constexpr sampler faceSampler(coord::normalized, address::clamp_to_edge, filter::linear, mip_filter::linear);
            float2 uv = float2(in.position.x * 0.5 + 0.5, 0.5 - in.position.y * 0.5);
            if (n.z < 0.0) uv.x = 1.0 - uv.x;
            base = faceMap.sample(faceSampler, uv).rgb;
        }

        float strandRidge = 0.0;
        float surface = m.properties.y;
        if (surface >= 1.0 && surface < 1.5) {
            // On a flange-facing side the turns appear as a spiral. On the barrel
            // they run along the reel width, with a slight slow traverse variation.
            float side = smoothstep(0.4, 0.78, abs(n.z));
            float wave = sin(theta * 2.0 + in.position.z * 17.0) * 0.12;
            float axis = mix(in.position.z, radius, side);
            // Use the continuous axis for the filter width so the atan seam does not blur the strand.
            float phase = 6.2831853 * (axis / m.properties.w + wave) - theta;
            float footprint = abs(fwidth(axis)) / m.properties.w;
            float detail = 1.0 - smoothstep(0.36, 1.03, footprint);
            float weave = sin(phase);
            float ridge = 0.5 + 0.5 * cos(phase);
            strandRidge = ridge * detail;
            if (m.catalog.x < 0.5) {
                n = normalize(n + mix(float3(0, 0, 1), radial, side) * weave * detail * 0.46);
                base *= 0.97 - detail * 0.23 * pow(ridge, 5.0);
            }
            roughness = clamp(roughness + 0.035 * detail * weave, 0.15, 0.95);
            base *= mix(0.82, 1.0, smoothstep(0.43, 0.56, radius));
            if (m.color.a > 0.5) {
                float edge = smoothstep(0.77, 0.93, radius);
                base *= 1.0 - 0.16 * side * edge;
            }
            if (surface > 1.35) {
                float fiber = fiber_noise(float2(axis * 360.0, theta * 140.0));
                base *= 0.9 + 0.21 * detail * fiber;
            }
        } else if (surface == 2.0) {
            float2 p = in.position.xy;
            float medium = fiber_noise(p * float2(27.0, 58.0));
            float fibers = fiber_noise(p * float2(83.0, 282.0));
            float availableDetail = 1.0 - smoothstep(0.35, 1.2, abs(fwidth(p.y)) * 140.0);
            base *= 0.94 + 0.13 * medium + 0.24 * availableDetail * (fibers - 0.5);
            base *= mix(0.78, 1.02, abs(n.z));
        } else if (surface == 3.0) {
            float axis = in.position.y + in.position.z;
            float stepping = sin(axis * 480.0);
            float visible = 1.0 - smoothstep(0.7, 3.2, abs(fwidth(axis)) * 480.0);
            base *= 1.0 + visible * stepping * 0.035 * (1.0 - max(abs(n.y), abs(n.z)));
        }

        n = normalize(in.axisX * n.x + in.axisY * n.y + in.axisZ * n.z);
        float3 view = normalize(float3(0, 0, 4.8) - in.world);
        float3 key = normalize(float3(-0.42, 0.68, 0.61));
        float3 fill = normalize(float3(0.76, 0.22, 0.51));
        float3 rim = normalize(float3(0.43, 0.63, -0.65));
        float diffuse = 0.30 + 0.16 * (0.5 + 0.5 * n.y)
            + 0.57 * max(0.0, dot(key, n)) + 0.24 * max(0.0, dot(fill, n)) + 0.22 * max(0.0, dot(rim, n));
        diffuse *= 1.0 + 0.13 * clamp(dot(in.world, float3(-0.52, 0.69, 0.46)), -1.0, 1.0);
        float3 reflected = reflect(-view, n);
        float grazing = pow(1.0 - saturate(dot(n, view)), 5.0);
        float reflection = softbox(reflected, key, roughness, 2.2) * 0.82
                         + softbox(reflected, fill, roughness, 3.1) * 0.45
                         + softbox(reflected, rim, roughness, 1.2) * 0.30;
        float metallic = m.properties.y == 0.0 ? m.color.a : 0.0;
        float3 specularColor = mix(float3(1.0), base, metallic * 0.8);
        float3 lit = base * diffuse * (1.0 - metallic * 0.27)
            + specularColor * reflection * (1.0 - roughness * 0.64) * (0.12 + 0.29 * metallic + 0.40 * grazing);
        if (surface > 1.05 && surface < 1.15) {
            lit += mix(sqrt(base), float3(1.0), 0.3) * reflection * (0.09 + 0.12 * strandRidge);
        } else if (surface > 1.15 && surface < 1.25) {
            float scattering = smoothstep(0.22, 0.83, 1.0 - dot(n, view));
            lit += sqrt(base) * scattering * (0.08 + 0.07 * strandRidge);
        } else if (surface > 1.25 && surface < 1.35) {
            float flake = smoothstep(0.955, 0.997, hash21(floor(float2(radius * 214.0 + in.position.z * 170.0, theta * 116.0))));
            float visible = 1.0 - smoothstep(0.24, 0.85, fwidth(radius + in.position.z) * 120.0);
            lit += flake * visible * (0.12 + 0.62 * reflection);
        }
        float opacity = m.properties.z < 1.0 ? mix(m.properties.z, 0.88, grazing) : 1.0;
        if (m.catalog.z > 0.5 && radius > 0.368 && radius < 0.875) opacity = 1.0;
        return float4(lit, opacity);
    }
    """
}

private nonisolated struct StudioPrinterRequest: Hashable, Sendable {
    let origin: URL
    let model: String
    let hasFeeder: Bool

    var assetName: String? {
        let name = model.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let key = name.hasPrefix("bambu lab ") ? String(name.dropFirst("bambu lab ".count)) : name
        return ["p1s", "p2s"].contains(key) ? key : nil
    }

    func asset(_ name: String) throws -> Data {
        guard let url = Bundle.main.url(forResource: name, withExtension: "glb") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try Data(contentsOf: url, options: .mappedIfSafe)
    }
}

private nonisolated struct StudioPrinterAssets: Hashable, Sendable {
    let request: StudioPrinterRequest
    let body: Data
    let feeder: Data?
}

private nonisolated struct StudioGLB {
    struct Part: Sendable {
        let node: String
        let surface: String
        let material: StudioMaterial
        var vertices: [StudioVertex]
    }

    struct Document: Decodable {
        struct Node: Decodable { let name: String; let mesh: Int }
        struct Mesh: Decodable {
            struct Primitive: Decodable {
                let attributes: [String: Int]
                let indices: Int
                let material: Int
                let mode: Int?
            }
            let primitives: [Primitive]
        }
        struct Accessor: Decodable {
            let bufferView: Int
            let byteOffset: Int?
            let count: Int
            let type: String
            let componentType: Int
        }
        struct BufferView: Decodable {
            let buffer: Int
            let byteOffset: Int?
            let byteLength: Int
            let byteStride: Int?
        }
        struct Material: Decodable {
            struct PBR: Decodable {
                let baseColorFactor: [Float]?
                let roughnessFactor: Float?
                let metallicFactor: Float?
            }
            let name: String
            let alphaMode: String?
            let pbrMetallicRoughness: PBR
        }
        let nodes: [Node]
        let meshes: [Mesh]
        let accessors: [Accessor]
        let bufferViews: [BufferView]
        let materials: [Material]
    }

    struct Layout {
        let offset: Int
        let stride: Int
        let count: Int
        let componentType: Int
    }

    let document: Document
    let binary: Data

    init?(_ data: Data) {
        guard data.count >= 28, data.count <= 8_000_000 else { return nil }
        guard let ranges = data.withUnsafeBytes({ bytes -> (Range<Int>, Range<Int>)? in
            func word(_ offset: Int) -> UInt32 {
                UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self))
            }
            guard word(0) == 0x46546C67, word(4) == 2, word(8) == data.count, word(16) == 0x4E4F534A else { return nil }
            let jsonEnd = 20 + Int(word(12))
            guard jsonEnd <= data.count - 8, word(jsonEnd + 4) == 0x004E4942 else { return nil }
            let binaryEnd = jsonEnd + 8 + Int(word(jsonEnd))
            guard binaryEnd == data.count else { return nil }
            return (20 ..< jsonEnd, (jsonEnd + 8) ..< binaryEnd)
        }), let document = try? JSONDecoder().decode(Document.self, from: data.subdata(in: ranges.0)) else { return nil }
        self.document = document
        binary = data.subdata(in: ranges.1)
    }

    static func printer(_ assets: StudioPrinterAssets) -> [Part] {
        guard let body = StudioGLB(assets.body) else { return [] }
        let lift: Float = assets.request.assetName == "p2s" ? 0.484 : 0.464
        var parts = body.parts(lift: 0)
        if let feeder = assets.feeder.flatMap(StudioGLB.init) { parts += feeder.parts(lift: lift) }
        var low = SIMD3<Float>(repeating: .infinity)
        var high = SIMD3<Float>(repeating: -.infinity)
        for part in parts {
            for vertex in part.vertices {
                let v = vertex.position
                low = simd_min(low, [v.x, v.y, v.z])
                high = simd_max(high, [v.x, v.y, v.z])
            }
        }
        let extent = high - low
        let size = max(extent.x, extent.y, extent.z)
        guard size.isFinite, size > 0 else { return [] }
        let center = (high + low) / 2
        let radius = max(size * 0.56, simd_length(extent) * 0.44)
        for index in parts.indices {
            parts[index].vertices = parts[index].vertices.map { vertex in
                let p = vertex.position
                let n = vertex.normal
                return StudioVertex((SIMD3(p.x, p.y, p.z) - center) / radius, [n.x, n.y, n.z])
            }
        }
        return parts
    }

    private func layout(_ index: Int, type: String, components: Int) -> Layout? {
        guard document.accessors.indices.contains(index) else { return nil }
        let accessor = document.accessors[index]
        guard document.bufferViews.indices.contains(accessor.bufferView), accessor.type == type,
              accessor.count > 0, accessor.count <= 500_000 else { return nil }
        let view = document.bufferViews[accessor.bufferView]
        let componentSize: Int
        switch accessor.componentType {
        case 5123: componentSize = 2
        case 5125, 5126: componentSize = 4
        default: return nil
        }
        let width = componentSize * components
        let start = view.byteOffset ?? 0
        let local = accessor.byteOffset ?? 0
        let stride = view.byteStride ?? width
        guard view.buffer == 0, start >= 0, start <= binary.count,
              view.byteLength > 0, view.byteLength <= binary.count - start,
              local >= 0, stride >= width, stride <= 256, local <= view.byteLength,
              width + (accessor.count - 1) * stride <= view.byteLength - local else { return nil }
        return Layout(offset: start + local, stride: stride, count: accessor.count, componentType: accessor.componentType)
    }

    private func parts(lift: Float) -> [Part] {
        binary.withUnsafeBytes { bytes in
            func vector(_ data: Layout, _ index: Int) -> SIMD3<Float> {
                let offset = data.offset + data.stride * index
                func value(_ axis: Int) -> Float {
                    Float(bitPattern: UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset + axis * 4, as: UInt32.self)))
                }
                return [value(0), value(1), value(2)]
            }
            return document.nodes.flatMap { node -> [Part] in
                guard document.meshes.indices.contains(node.mesh) else { return [] }
                return document.meshes[node.mesh].primitives.compactMap { primitive -> Part? in
                    guard (primitive.mode ?? 4) == 4, let p = primitive.attributes["POSITION"],
                          let n = primitive.attributes["NORMAL"], let positions = layout(p, type: "VEC3", components: 3),
                          let normals = layout(n, type: "VEC3", components: 3),
                          let indices = layout(primitive.indices, type: "SCALAR", components: 1),
                          positions.componentType == 5126, normals.componentType == 5126,
                          indices.componentType != 5126, indices.count.isMultiple(of: 3), positions.count == normals.count,
                          document.materials.indices.contains(primitive.material) else { return nil }
                    var vertices: [StudioVertex] = []
                    vertices.reserveCapacity(indices.count)
                    for i in 0 ..< indices.count {
                        let offset = indices.offset + indices.stride * i
                        let index = indices.componentType == 5123
                            ? Int(UInt16(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt16.self)))
                            : Int(UInt32(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: UInt32.self)))
                        guard index < positions.count else { return nil }
                        let position = vector(positions, index) + [0, lift, 0]
                        let normal = vector(normals, index)
                        guard position.x.isFinite, position.y.isFinite, position.z.isFinite,
                              normal.x.isFinite, normal.y.isFinite, normal.z.isFinite else { return nil }
                        vertices.append(StudioVertex(position, normal))
                    }
                    let m = document.materials[primitive.material]
                    let params = m.pbrMetallicRoughness
                    let factor = params.baseColorFactor ?? [1, 1, 1, 1]
                    guard factor.count == 4 else { return nil }
                    let material = StudioMaterial(linearRGB: [factor[0], factor[1], factor[2]],
                                                  roughness: params.roughnessFactor ?? 0.5,
                                                  metallic: params.metallicFactor ?? 0,
                                                  opacity: m.alphaMode == "BLEND" ? factor[3] : 1)
                    return Part(node: node.name, surface: m.name, material: material, vertices: vertices)
                }
            }
        }
    }
}

nonisolated struct StudioReelTurn: Equatable {
    let from: SIMD3<Float>
    let to: SIMD3<Float>
    let start: TimeInterval
    let duration: TimeInterval

    func pose(at time: TimeInterval) -> SIMD3<Float> {
        let linear = Float(min(max((time - start) / duration, 0), 1))
        // The shelf uses the same smoothstep as the shared renderer's reveal turn.
        let progress = linear * linear * (3 - 2 * linear)
        return from + SIMD3(Self.arc(from.x, to.x), to.y - from.y, Self.arc(from.z, to.z)) * progress
    }

    func finished(at time: TimeInterval) -> Bool { time >= start + duration }

    private static func arc(_ a: Float, _ b: Float) -> Float {
        atan2(sin(b - a), cos(b - a))
    }
}

nonisolated enum StudioReelMotion {
    static let turnDuration: TimeInterval = 0.25
    static let openDuration: TimeInterval = 0.36
    static let closeDuration: TimeInterval = 0.26

    static func visible(_ frame: CGRect, within viewport: CGRect) -> Bool {
        guard !frame.isEmpty, !frame.isInfinite, !frame.isNull,
              frame.width.isFinite, frame.height.isFinite, frame.minX.isFinite, frame.minY.isFinite else { return false }
        let intersection = frame.intersection(viewport)
        return !intersection.isNull && intersection.width > 1 && intersection.height > 1
    }

    static func flightFrame(from source: CGRect, to destination: CGRect, atDestination: Bool) -> CGRect {
        let target = atDestination ? destination : source
        let size = min(target.width, target.height)
        return CGRect(x: target.midX - size / 2, y: target.midY - size / 2, width: size, height: size)
    }

    static func orbit(from pose: SIMD3<Float>, displacement: CGSize) -> SIMD3<Float> {
        let yaw = (pose.x + Float(displacement.width) * 0.012).truncatingRemainder(dividingBy: 2 * .pi)
        let pitch = min(max(pose.y + Float(displacement.height) * 0.010, -1.45), 1.45)
        return [yaw, pitch, pose.z]
    }
}

struct StudioReelPreviewMotion {
    var turnDuration: TimeInterval? = nil
    var hovering = false
    var suspended = false
    var zoom: Float? = nil
    var reference: StudioReelViewportReference? = nil
    var onInteraction: (() -> Void)? = nil
    var reveal: StudioReelReveal? = nil
    var freeOrbit = false
}

nonisolated struct StudioReelReveal {
    let id: String
    var from: SIMD3<Float> = [-1.12, -0.10, 0]
    var duration = StudioReelMotion.turnDuration
}

@MainActor final class StudioReelViewportReference {
    private(set) var pose: SIMD3<Float>?
    private(set) var zoom: Float = 1

    func update(pose: SIMD3<Float>, zoom: Float) {
        self.pose = pose
        self.zoom = zoom
    }
}


// Keep JS geometry generation and STL/GLB parsing off the touch and render thread.
private actor StudioGeometryWorker {
    static let shared = StudioGeometryWorker()
    private lazy var catalogSource = StudioCatalogMeshSource()

    func catalog(_ reel: StudioCatalogReel) -> [[StudioVertex]] {
        guard !Task.isCancelled else { return [] }
        return catalogSource?.mesh(for: reel) { floats in
            var slices = Array(repeating: [StudioVertex](), count: 8)
            for index in stride(from: 0, to: floats.count, by: 21) {
                let tag = floats[index + 6]
                guard tag.isFinite, (0..<8).contains(tag) else { continue }
                let material = Int(tag)
                for vertex in 0..<3 {
                    let start = index + vertex * 7
                    slices[material].append(StudioVertex([floats[start], floats[start + 1], floats[start + 2]],
                                                        [floats[start + 3], floats[start + 4], floats[start + 5]]))
                }
            }
            return slices
        } ?? [[], StudioGeometry.looseCoil(pitch: reel.pitch)]
    }

    func stl(_ data: Data) -> [Int: [StudioVertex]] {
        Task.isCancelled ? [:] : StudioGeometry.stl(data)
    }

    func design(_ data: Data) -> StudioDesignGeometry? {
        Task.isCancelled ? nil : StudioDesignGeometry.decode(data)
    }

    func printerAssets(_ request: StudioPrinterRequest, name: String) throws -> StudioPrinterAssets {
        try Task.checkCancellation()
        return try StudioPrinterAssets(request: request, body: request.asset(name),
                                       feeder: request.hasFeeder ? request.asset("ams-2-pro") : nil)
    }

    func printer(_ assets: StudioPrinterAssets) -> [StudioGLB.Part] {
        Task.isCancelled ? [] : StudioGLB.printer(assets)
    }
}
