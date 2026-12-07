import MetalKit
import SwiftUI
import UIKit
import simd

nonisolated enum StudioDesignToolpathCamera: String, CaseIterable, Identifiable, Sendable {
    case isometric, front, rear, left, right, top, bottom

    var id: Self { self }
    var title: String { rawValue.capitalized }

    fileprivate var angles: SIMD2<Float> {
        switch self {
        case .isometric: [0.66, 0.55]
        case .front: [0, 0]
        case .rear: [.pi, 0]
        case .left: [-.pi / 2, 0]
        case .right: [.pi / 2, 0]
        case .top: [0, .pi / 2]
        case .bottom: [0, -.pi / 2]
        }
    }
}

struct PhoneDesignToolpathView: View {
    let path: StudioDesignToolpath
    let layer: Int
    let cumulative: Bool
    let step: Int?
    var camera: StudioDesignToolpathCamera = .isometric
    var cameraRequest = 0
    var freeOrbit = false

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        if let renderer = ToolpathMetalRenderer.shared {
            ToolpathMetalSurface(renderer: renderer, path: path, layer: layer, cumulative: cumulative,
                                 step: step, camera: camera, cameraRequest: cameraRequest, freeOrbit: freeOrbit,
                                 dark: colorScheme == .dark)
        } else {
            ContentUnavailableView("Toolpath preview unavailable", systemImage: "cube.transparent",
                                   description: Text("Metal is unavailable on this device."))
        }
    }
}

private struct ToolpathMetalSurface: UIViewRepresentable {
    let renderer: ToolpathMetalRenderer
    let path: StudioDesignToolpath
    let layer: Int
    let cumulative: Bool
    let step: Int?
    let camera: StudioDesignToolpathCamera
    let cameraRequest: Int
    let freeOrbit: Bool
    let dark: Bool

    func makeUIView(context: Context) -> ToolpathMetalViewport {
        ToolpathMetalViewport(renderer: renderer)
    }

    func updateUIView(_ view: ToolpathMetalViewport, context: Context) {
        view.configure(path: path, layer: layer, cumulative: cumulative, step: step, camera: camera,
                       request: cameraRequest, freeOrbit: freeOrbit, dark: dark)
    }

    static func dismantleUIView(_ view: ToolpathMetalViewport, coordinator: ()) {
        view.releasePath()
    }
}

@MainActor
private final class ToolpathMetalViewport: MTKView, UIGestureRecognizerDelegate {
    private let renderer: ToolpathMetalRenderer
    private var study: UUID?
    private var scene: ToolpathMetalScene?
    private var camera: StudioDesignToolpathCamera = .isometric
    private var cameraRequest = 0
    private var wasConfigured = false
    private var angles = StudioDesignToolpathCamera.isometric.angles
    private var orbitStart = SIMD2<Float>.zero
    private var zoom: Float = 1
    private var pinchStart: Float = 1
    private var shift = SIMD2<Float>.zero
    private var panStart = SIMD2<Float>.zero
    private var moves = 0..<0
    private var endpoint: SIMD3<Float>?
    private var freeOrbit = false
    private var dark = false
    private var orbitAxis: OrbitAxis?

    private enum OrbitAxis { case horizontal, vertical, both }

    init(renderer: ToolpathMetalRenderer) {
        self.renderer = renderer
        super.init(frame: .zero, device: renderer.device)
        colorPixelFormat = .bgra8Unorm_srgb
        depthStencilPixelFormat = .depth32Float
        sampleCount = renderer.sampleCount
        isPaused = true
        enableSetNeedsDisplay = true
        autoResizeDrawable = false
        isAccessibilityElement = true
        accessibilityLabel = String(localized: "Interactive extrusion paths")
        accessibilityHint = String(localized: "Drag to rotate. Pinch to zoom. Drag with two fingers to pan.")
        accessibilityCustomActions = [
            UIAccessibilityCustomAction(name: String(localized: "Rotate left")) { [weak self] _ in
                self?.rotate(by: [-0.24, 0])
                return true
            },
            UIAccessibilityCustomAction(name: String(localized: "Rotate right")) { [weak self] _ in
                self?.rotate(by: [0.24, 0])
                return true
            },
            UIAccessibilityCustomAction(name: String(localized: "Zoom in")) { [weak self] _ in
                self?.adjustZoom(by: 1.2)
                return true
            },
            UIAccessibilityCustomAction(name: String(localized: "Zoom out")) { [weak self] _ in
                self?.adjustZoom(by: 1 / 1.2)
                return true
            },
        ]

        let orbit = UIPanGestureRecognizer(target: self, action: #selector(orbitView))
        orbit.maximumNumberOfTouches = 1
        addGestureRecognizer(orbit)
        let pan = UIPanGestureRecognizer(target: self, action: #selector(panView))
        pan.minimumNumberOfTouches = 2
        pan.delegate = self
        addGestureRecognizer(pan)
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinchView))
        pinch.delegate = self
        addGestureRecognizer(pinch)
    }

    required init(coder: NSCoder) { fatalError("ToolpathMetalViewport is created by SwiftUI") }

    func configure(path: StudioDesignToolpath, layer: Int, cumulative: Bool, step: Int?,
                   camera: StudioDesignToolpathCamera, request: Int, freeOrbit: Bool, dark: Bool) {
        let nextMoves = path.range(layer: layer, cumulative: cumulative, step: step)
        let nextEndpoint = step == nil || step == 0 ? nil : path.endpoint(layer: layer, step: step)
        let changedStudy = study != path.id
        let changedCamera = !wasConfigured || self.camera != camera || cameraRequest != request
        let needsDraw = changedStudy || changedCamera || moves != nextMoves || endpoint != nextEndpoint || self.dark != dark
        if changedStudy {
            study = path.id
            scene = renderer.makeScene(path)
        }
        if changedCamera {
            angles = camera.angles
            zoom = 1
            shift = .zero
        }
        wasConfigured = true
        self.camera = camera
        self.cameraRequest = request
        self.freeOrbit = freeOrbit
        self.dark = dark
        moves = nextMoves
        endpoint = nextEndpoint
        if needsDraw { setNeedsDisplay() }
    }

    func releasePath() {
        study = nil
        scene = nil
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        let scale = min(contentScaleFactor, 1600 / max(bounds.width, bounds.height))
        let next = CGSize(width: (bounds.width * scale).rounded(), height: (bounds.height * scale).rounded())
        if next != drawableSize {
            drawableSize = next
            setNeedsDisplay()
        }
    }

    override func draw(_ rect: CGRect) {
        guard window != nil, drawableSize.width > 1, drawableSize.height > 1,
              let scene
        else { return }
        renderer.draw(view: self, scene: scene, angles: angles, shift: shift, zoom: zoom,
                      moves: moves, endpoint: endpoint, dark: dark)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        (gestureRecognizer is UIPinchGestureRecognizer && otherGestureRecognizer is UIPanGestureRecognizer)
            || (gestureRecognizer is UIPanGestureRecognizer && otherGestureRecognizer is UIPinchGestureRecognizer)
    }

    private func rotate(by delta: SIMD2<Float>) {
        let next = angles + delta
        angles = [next.x.truncatingRemainder(dividingBy: 2 * .pi), min(max(next.y, -.pi / 2), .pi / 2)]
        setNeedsDisplay()
    }

    private func adjustZoom(by multiplier: Float) {
        zoom = min(15, max(0.55, zoom * multiplier))
        setNeedsDisplay()
    }

    @objc private func orbitView(_ gesture: UIPanGestureRecognizer) {
        if gesture.state == .began {
            orbitStart = angles
            orbitAxis = freeOrbit ? .both : nil
        }
        guard gesture.state == .began || gesture.state == .changed else { return }
        let distance = gesture.translation(in: self)
        if orbitAxis == nil {
            let horizontal = abs(distance.x), vertical = abs(distance.y)
            guard max(horizontal, vertical) >= 6 else { return }
            if horizontal > vertical * 1.35 { orbitAxis = .horizontal }
            else if vertical > horizontal * 1.35 { orbitAxis = .vertical }
            else { orbitAxis = .both }
        }
        angles = orbitStart
        rotate(by: [orbitAxis == .vertical ? 0 : Float(-distance.x) * 0.009,
                    orbitAxis == .horizontal ? 0 : Float(distance.y) * 0.009])
    }

    @objc private func panView(_ gesture: UIPanGestureRecognizer) {
        if gesture.state == .began { panStart = shift }
        guard gesture.state == .began || gesture.state == .changed else { return }
        let delta = gesture.translation(in: self)
        guard bounds.width > 0, bounds.height > 0 else { return }
        let next = panStart + SIMD2<Float>(2 * Float(delta.x / bounds.width), -2 * Float(delta.y / bounds.height))
        shift = simd_clamp(next, SIMD2(repeating: -1.5), SIMD2(repeating: 1.5))
        setNeedsDisplay()
    }

    @objc private func pinchView(_ gesture: UIPinchGestureRecognizer) {
        if gesture.state == .began { pinchStart = zoom }
        guard gesture.state == .began || gesture.state == .changed else { return }
        zoom = pinchStart
        adjustZoom(by: Float(gesture.scale))
    }
}

private struct ToolpathMetalScene {
    let moves: MTLBuffer
    let colors: MTLBuffer
    let center: SIMD3<Float>
    let radius: Float
    let grid: SIMD4<Float>
}

private struct ToolpathMetalUniforms {
    let right: SIMD4<Float>
    let up: SIMD4<Float>
    let eye: SIMD4<Float>
    let center: SIMD4<Float>
    let screen: SIMD4<Float>
    let grid: SIMD4<Float>
    let marker: SIMD4<Float>
}

@MainActor
private final class ToolpathMetalRenderer {
    static let shared = ToolpathMetalRenderer()
    static let gridLineCount = 11
    let device: MTLDevice
    let sampleCount: Int
    private let queue: MTLCommandQueue
    private let depth: MTLDepthStencilState
    private let plate: MTLRenderPipelineState
    private let road: MTLRenderPipelineState
    private let marker: MTLRenderPipelineState

    init?() {
        guard let device = MTLCreateSystemDefaultDevice(),
              let queue = device.makeCommandQueue()
        else { return nil }
        let samples = device.supportsTextureSampleCount(4) ? 4 : 1
        let description = MTLDepthStencilDescriptor()
        description.depthCompareFunction = .lessEqual
        description.isDepthWriteEnabled = true
        guard let depth = device.makeDepthStencilState(descriptor: description) else { return nil }
        do {
            let library = try device.makeLibrary(source: Self.shader, options: nil)
            let configuration = MTLRenderPipelineDescriptor()
            configuration.rasterSampleCount = samples
            configuration.depthAttachmentPixelFormat = .depth32Float
            configuration.colorAttachments[0].pixelFormat = .bgra8Unorm_srgb
            func makePipeline(_ vertex: String, _ fragment: String) throws -> MTLRenderPipelineState {
                configuration.vertexFunction = library.makeFunction(name: vertex)
                configuration.fragmentFunction = library.makeFunction(name: fragment)
                return try device.makeRenderPipelineState(descriptor: configuration)
            }
            plate = try makePipeline("slice_plate_vertex", "slice_plate_fragment")
            road = try makePipeline("slice_road_vertex", "slice_road_fragment")
            marker = try makePipeline("slice_marker_vertex", "slice_marker_fragment")
        } catch {
            NSLog("Lab Studio toolpath Metal pipeline unavailable: %@", String(describing: error))
            return nil
        }
        self.device = device
        self.sampleCount = samples
        self.queue = queue
        self.depth = depth
    }

    func makeScene(_ path: StudioDesignToolpath) -> ToolpathMetalScene? {
        let moves = path.withUnsafeMoves { bytes in
            bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
        }
        var colors = [SIMD4<Float>](repeating: [0.32, 0.32, 0.32, 1], count: 64)
        for channel in path.channels {
            let rgb = UInt32(channel.color.dropFirst(), radix: 16) ?? 0x999999
            let components = SIMD3(Float((rgb >> 16) & 255), Float((rgb >> 8) & 255), Float(rgb & 255)) / 255
            colors[channel.id - 1] = SIMD4(Self.linear(components.x), Self.linear(components.y),
                                          Self.linear(components.z), 1)
        }
        let palette = colors.withUnsafeBytes { bytes in
            bytes.baseAddress.flatMap { device.makeBuffer(bytes: $0, length: bytes.count, options: .storageModeShared) }
        }
        guard let moves, let palette else { return nil }
        let extent = SIMD3(path.bounds.z - path.bounds.x, path.bounds.w - path.bounds.y,
                           path.elevation.upperBound - path.elevation.lowerBound)
        let center = SIMD3(path.bounds.x, path.bounds.y, path.elevation.lowerBound) + extent / 2
        let radius = max(1, simd_length(extent) / 2)
        let floor = min(-0.02, path.elevation.lowerBound - 0.02)
        return ToolpathMetalScene(moves: moves, colors: palette, center: center, radius: radius,
                                  grid: [center.x, center.y, floor, max(0.55 * max(extent.x, extent.y), 2)])
    }

    func draw(view: MTKView, scene: ToolpathMetalScene, angles: SIMD2<Float>, shift: SIMD2<Float>,
              zoom: Float, moves: Range<Int>, endpoint: SIMD3<Float>?, dark: Bool) {
        view.clearColor = dark ? MTLClearColor(red: 0.025, green: 0.031, blue: 0.041, alpha: 1)
                               : MTLClearColor(red: 0.90, green: 0.92, blue: 0.96, alpha: 1)
        guard let drawable = view.currentDrawable, let pass = view.currentRenderPassDescriptor,
              let command = queue.makeCommandBuffer(), let encoder = command.makeRenderCommandEncoder(descriptor: pass)
        else { return }

        let yaw = angles.x, pitch = angles.y
        let right = SIMD3(cos(yaw), sin(yaw), 0)
        let eye = SIMD3(cos(pitch) * sin(yaw), -cos(pitch) * cos(yaw), sin(pitch))
        let up = simd_cross(eye, right)
        let width = Float(view.drawableSize.width), height = Float(view.drawableSize.height)
        let scale = 0.9 * min(width, height) * zoom / scene.radius
        var uniforms = ToolpathMetalUniforms(
            right: SIMD4(right, shift.x), up: SIMD4(up, shift.y), eye: SIMD4(eye, 0.23 / scene.radius),
            center: SIMD4(scene.center, dark ? 1 : 0), screen: [scale / width, scale / height, 2 / width, 2 / height],
            grid: scene.grid, marker: SIMD4(endpoint ?? .zero, max(6, 6 * width / max(1, Float(view.bounds.width))))
        )
        encoder.setDepthStencilState(depth)
        encoder.setVertexBytes(&uniforms, length: MemoryLayout<ToolpathMetalUniforms>.stride, index: 0)
        encoder.setRenderPipelineState(plate)
        encoder.drawPrimitives(type: .line, vertexStart: 0, vertexCount: 4 * Self.gridLineCount)

        if !moves.isEmpty {
            encoder.setRenderPipelineState(road)
            // Offset a draw into the uploaded stream with the instance ID.
            // Buffer offsets on iPhone can require more alignment than a 36-byte record.
            encoder.setVertexBuffer(scene.moves, offset: 0, index: 1)
            encoder.setVertexBuffer(scene.colors, offset: 0, index: 2)
            var firstMove = UInt32(moves.lowerBound)
            encoder.setVertexBytes(&firstMove, length: MemoryLayout<UInt32>.size, index: 3)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4, instanceCount: moves.count)
        }
        if endpoint != nil {
            encoder.setRenderPipelineState(marker)
            encoder.drawPrimitives(type: .triangleStrip, vertexStart: 0, vertexCount: 4)
        }
        encoder.endEncoding()
        command.present(drawable)
        command.commit()
    }

    private static func linear(_ sRGB: Float) -> Float {
        sRGB <= 0.04045 ? sRGB / 12.92 : pow((sRGB + 0.055) / 1.055, 2.4)
    }

    private static let shader = """
    #include <metal_stdlib>
    using namespace metal;
    struct Scene {
        float4 right, up, eye, center, screen, grid, marker;
    };
    struct Move {
        packed_float3 from, to, bead;
    };
    static float2 corner(uint vid) {
        return float2((vid & 1) ? 1.0 : 0.0, (vid & 2) ? 1.0 : -1.0);
    }
    static float4 project(float3 position, constant Scene &s, float2 offset = float2(0)) {
        float3 p = position - s.center.xyz;
        float2 point = float2(dot(p, s.right.xyz), dot(p, s.up.xyz)) + offset;
        return float4(point * s.screen.xy + float2(s.right.w, s.up.w),
                      clamp(0.5 - dot(p, s.eye.xyz) * s.eye.w, 0.02, 0.98), 1.0);
    }
    struct PlateVertex {
        float4 position [[position]];
        float shade;
    };
    vertex PlateVertex slice_plate_vertex(uint vid [[vertex_id]], constant Scene &s [[buffer(0)]]) {
        uint line = vid / 2;
        float limit = (vid & 1) ? s.grid.w : -s.grid.w;
        float offset = (float(line % 11) / 5.0 - 1.0) * s.grid.w;
        float2 point = line < 11 ? float2(limit, offset) : float2(offset, limit);
        PlateVertex out;
        out.position = project(float3(s.grid.xy + point, s.grid.z), s);
        out.shade = s.center.w > 0.5 ? 0.062 : 0.75;
        return out;
    }
    fragment half4 slice_plate_fragment(PlateVertex in [[stage_in]]) {
        return half4(half3(in.shade, in.shade * 1.08, in.shade * 1.17), 1);
    }
    struct RoadVertex {
        float4 position [[position]];
        float3 color;
        float2 local, size, lighting;
    };
    vertex RoadVertex slice_road_vertex(uint vid [[vertex_id]], uint instance [[instance_id]],
                                        constant Scene &s [[buffer(0)]], device const Move *moves [[buffer(1)]],
                                        constant float4 *colors [[buffer(2)]], constant uint &first [[buffer(3)]]) {
        Move m = moves[first + instance];
        float3 from = float3(m.from);
        float3 to = float3(m.to);
        float3 bead = float3(m.bead);
        float3 delta = to - from;
        float2 line = float2(dot(delta, s.right.xyz), dot(delta, s.up.xyz));
        float length2D = length(line);
        float2 tangent = length2D > 0.00001 ? line / length2D : float2(1, 0);
        float2 normal = float2(-tangent.y, tangent.x);
        float linearXY = length(delta.xy);
        float2 axis = linearXY > 0.00001 ? float2(-delta.y, delta.x) / linearXY : float2(1, 0);
        float2 side = float2(dot(s.right.xy, axis), dot(s.up.xy, axis));
        float radius = max(0.001, 0.5 * length(float2(bead.x * dot(side, normal),
                                                      bead.y * dot(float2(s.right.z, s.up.z), normal))));
        float2 c = corner(vid);
        float3 position = mix(from, to, c.x) - float3(0, 0, bead.y * 0.5);
        float2 offset = (tangent * (2 * c.x - 1) + normal * c.y) * radius;
        float length3D = length(delta);
        float3 direction = length3D > 0.00001 ? delta / length3D : s.right.xyz;
        float3 face = s.eye.xyz - direction * dot(s.eye.xyz, direction);
        face = length(face) > 0.0001 ? normalize(face) : s.eye.xyz;
        float3 across = s.right.xyz * normal.x + s.up.xyz * normal.y;
        float3 key = normalize(-0.75 * s.right.xyz + 0.60 * s.up.xyz + 0.42 * s.eye.xyz);
        RoadVertex out;
        out.position = project(position, s, offset);
        out.local = float2(mix(-radius, length2D + radius, c.x), c.y * radius);
        out.size = float2(length2D, radius);
        out.lighting = float2(dot(face, key), dot(across, key));
        out.color = colors[uint(bead.z) - 1].xyz;
        return out;
    }
    fragment half4 slice_road_fragment(RoadVertex in [[stage_in]]) {
        float2 edge = float2(in.local.x - clamp(in.local.x, 0.0, in.size.x), in.local.y) / in.size.y;
        float distance = dot(edge, edge);
        if (distance > 1) discard_fragment();
        float diffuse = max(0.0, dot(in.lighting, float2(sqrt(max(0.0, 1.0 - distance)), edge.y)));
        return half4(half3(in.color * (0.58 + 0.42 * diffuse)), 1);
    }
    struct MarkerVertex {
        float4 position [[position]];
        float2 local;
    };
    vertex MarkerVertex slice_marker_vertex(uint vid [[vertex_id]], constant Scene &s [[buffer(0)]]) {
        MarkerVertex out;
        float2 c = corner(vid);
        out.local = float2(2 * c.x - 1, c.y);
        out.position = project(s.marker.xyz, s);
        out.position.xy += out.local * s.marker.w * s.screen.zw;
        out.position.z = 0.01;
        return out;
    }
    fragment half4 slice_marker_fragment(MarkerVertex in [[stage_in]]) {
        float ring = length(in.local);
        if (ring > 1) discard_fragment();
        half fill = ring > 0.86 ? 0.018h : ring > 0.60 ? 1.0h : 0.035h;
        return half4(fill, fill, fill, 1);
    }
    """
}
