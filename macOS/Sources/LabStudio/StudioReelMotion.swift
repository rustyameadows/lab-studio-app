import AppKit
import SwiftUI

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
}

@MainActor final class StudioReelViewportReference {
    private(set) var pose: SIMD3<Float>?
    private(set) var zoom: Float = 1

    func update(pose: SIMD3<Float>, zoom: Float) {
        self.pose = pose
        self.zoom = zoom
    }
}

@MainActor final class StudioLibraryReelReferences {
    private var frames: [String: CGRect] = [:]
    private var viewports: [String: StudioReelViewportReference] = [:]

    func viewport(_ id: String) -> StudioReelViewportReference {
        if let existing = viewports[id] { return existing }
        let reference = StudioReelViewportReference()
        viewports[id] = reference
        return reference
    }

    func update(_ id: String, frame: CGRect) { frames[id] = frame }
    func frame(_ id: String) -> CGRect? { frames[id] }

    func remove(_ id: String) {
        frames.removeValue(forKey: id)
        viewports.removeValue(forKey: id)
    }
}

struct StudioReelInspectionRequest: Identifiable {
    let token = UUID()
    let record: StudioRecord
    let carrier: StudioFields?
    let pose: SIMD3<Float>
    let origin: CGRect?
    let pointer: Bool

    var id: String { record.id }
}

struct StudioLibraryInspectionPortal: View {
    nonisolated static let coordinateSpace = "library-reel-portal"

    let studio: StudioWorkspace
    let request: StudioReelInspectionRequest
    let size: CGSize
    let source: () -> CGRect?
    let onDismiss: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var phase = Phase.waiting
    @State private var flight: Flight?
    @State private var detailFrame: CGRect = .zero
    @State private var detailClip: CGRect = .zero
    @State private var shown = false
    @State private var canClose = true
    @State private var detailCamera = StudioReelViewportReference()

    private enum Phase { case waiting, opening, open, closing }

    private struct Flight: Identifiable {
        let id = UUID()
        let source: CGRect
        let destination: CGRect
        var atDestination: Bool
        var pose: SIMD3<Float>
        var turn: TimeInterval? = nil
        var sizeScale: Float = 1

        var frame: CGRect {
            StudioReelMotion.flightFrame(from: source, to: destination, atDestination: atDestination)
        }
    }

    var body: some View {
        ZStack {
            Color.black.opacity(shown ? 0.32 : 0)
                .contentShape(Rectangle())
                .onTapGesture(perform: close)
                .accessibilityHidden(true)

            StudioFilamentInspection(studio: studio, initial: request, detailCamera: detailCamera,
                                     reelCovered: flight != nil, canClose: $canClose,
                                     close: close, activity: { settleEntry() }, measureReel: updateDetailFrame,
                                     measureViewport: updateDetailClip)
            .frame(width: max(1, min(845, size.width - 32)), height: max(1, min(650, size.height - 32)))
            .background(.white, in: RoundedRectangle(cornerRadius: 15))
            .clipShape(.rect(cornerRadius: 15))
            .shadow(color: .black.opacity(0.20), radius: 22, y: 12)
            .contentShape(Rectangle())
            .opacity(shown ? 1 : 0)
            .allowsHitTesting(phase != .closing)
            .accessibilityAddTraits(.isModal)

            if let flight {
                let frame = flight.frame
                let raster = max(min(flight.destination.width, flight.destination.height), 1)
                StudioFilamentReel(record: request.record, profile: request.carrier, interactive: false,
                                   initialPose: flight.pose,
                                   motion: StudioReelPreviewMotion(turnDuration: flight.turn))
                    .frame(width: raster, height: raster)
                    .scaleEffect(frame.width / raster * CGFloat(flight.sizeScale))
                    .position(x: frame.midX, y: frame.midY)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                    .id(flight.id)
                    .onAppear { animateFlight(flight.id) }
            }
        }
        .frame(width: size.width, height: size.height)
        .onAppear {
            if !mayTravel || request.origin == nil { settleEntry(fade: reduceMotion) }
        }
        .onChange(of: request.id) { settleEntry() }
        .onChange(of: size) { settleGeometry() }
        .onChange(of: reduceMotion) { settleGeometry() }
    }

    private var viewport: CGRect { CGRect(origin: .zero, size: size) }
    private var mayTravel: Bool { request.pointer && !reduceMotion }
    private var visibleDetail: Bool { StudioReelMotion.visible(detailFrame, within: viewport.intersection(detailClip)) }

    private func drawerEasing(_ duration: TimeInterval) -> Animation {
        .timingCurve(0.32, 0.72, 0, 1, duration: duration)
    }

    private func updateDetailFrame(_ frame: CGRect) {
        if phase == .opening, abs(frame.midY - detailFrame.midY) > 1 { settleEntry() }
        detailFrame = frame
        prepareEntrance()
    }

    private func updateDetailClip(_ frame: CGRect) {
        detailClip = frame
        prepareEntrance()
    }

    private func prepareEntrance() {
        guard phase == .waiting else { return }
        guard mayTravel, let origin = request.origin, StudioReelMotion.visible(origin, within: viewport) else {
            settleEntry(fade: reduceMotion)
            return
        }
        guard visibleDetail else { return }
        phase = .opening
        flight = Flight(source: origin, destination: detailFrame, atDestination: false, pose: request.pose)
    }

    private func animateFlight(_ id: UUID) {
        guard flight?.id == id else { return }
        if phase == .opening {
            withAnimation(.easeOut(duration: 0.18)) { shown = true }
            withAnimation(drawerEasing(StudioReelMotion.openDuration), completionCriteria: .logicallyComplete) {
                flight?.atDestination = true
            } completion: {
                guard phase == .opening, flight?.id == id else { return }
                settleEntry()
            }
        } else if phase == .closing {
            animateReturn(id)
        }
    }

    private func close() {
        guard canClose, phase != .closing else { return }
        let previous = phase
        phase = .closing
        guard mayTravel, let origin = source(), StudioReelMotion.visible(origin, within: viewport),
              visibleDetail, previous != .waiting else {
            if reduceMotion, shown {
                withAnimation(.easeOut(duration: 0.16), completionCriteria: .logicallyComplete) {
                    shown = false
                } completion: { onDismiss() }
            } else { onDismiss() }
            return
        }
        if previous == .opening, let flight {
            animateReturn(flight.id)
        } else {
            flight = Flight(source: origin, destination: detailFrame, atDestination: true,
                            pose: detailCamera.pose ?? request.pose, sizeScale: detailCamera.zoom)
        }
    }

    private func animateReturn(_ id: UUID) {
        guard phase == .closing, flight?.id == id else { return }
        withAnimation(.easeOut(duration: 0.18)) { shown = false }
        withAnimation(drawerEasing(StudioReelMotion.closeDuration), completionCriteria: .logicallyComplete) {
            flight?.turn = StudioReelMotion.closeDuration * 0.78
            flight?.pose = request.pose
            flight?.sizeScale = 1
            flight?.atDestination = false
        } completion: {
            guard phase == .closing, flight?.id == id else { return }
            onDismiss()
        }
    }

    private func settleEntry(fade: Bool = false) {
        guard phase == .waiting || phase == .opening else { return }
        phase = .open
        flight = nil
        if fade { withAnimation(.easeOut(duration: 0.18)) { shown = true } }
        else { shown = true }
    }

    private func settleGeometry() {
        if phase == .closing { onDismiss() }
        else { settleEntry() }
    }
}
