import CoreGraphics
import Foundation
import Testing
@testable import LabStudio

@Test func reelRetargetUsesItsCurrentPoseAndShortestAngle() {
    let opening = StudioReelTurn(from: [3.10, -0.03, 3.12], to: [-3.10, -0.12, -3.12], start: 1, duration: 0.25)
    let interruption = opening.pose(at: 1.10)
    #expect(abs(interruption.x - 3.13) < 0.02)
    #expect(abs(interruption.z - 3.13) < 0.02)
    let returning = StudioReelTurn(from: interruption, to: opening.from, start: 1.10, duration: 0.26)
    #expect(returning.pose(at: 1.10) == interruption)
    #expect(abs(returning.pose(at: 1.37).x - opening.from.x) < 0.001)
    #expect(abs(returning.pose(at: 1.37).z - opening.from.z) < 0.001)
    #expect(!returning.finished(at: 1.34))
    #expect(returning.finished(at: 1.37))
}

@Test func heroKeepsReelCenterAndUniformScaleAtBothEnds() {
    let source = CGRect(x: 19, y: 74, width: 150, height: 94)
    let destination = CGRect(x: 180, y: 163, width: 511, height: 285)
    let small = StudioReelMotion.flightFrame(from: source, to: destination, atDestination: false)
    let large = StudioReelMotion.flightFrame(from: source, to: destination, atDestination: true)
    #expect(small == CGRect(x: 47, y: 74, width: 94, height: 94))
    #expect(large == CGRect(x: 293, y: 163, width: 285, height: 285))
}

@Test func heroRejectsDetachedOrEffectivelyHiddenReels() {
    let clip = CGRect(x: 0, y: 0, width: 500, height: 300)
    #expect(!StudioReelMotion.visible(.zero, within: clip))
    #expect(!StudioReelMotion.visible(.infinite, within: clip))
    #expect(!StudioReelMotion.visible(CGRect(x: 10, y: 299, width: 100, height: 80), within: clip))
    #expect(!StudioReelMotion.visible(CGRect(x: 10, y: 305, width: 100, height: 80), within: clip))
    #expect(StudioReelMotion.visible(CGRect(x: 465, y: 270, width: 100, height: 80), within: clip))
}

@Test func directReelOrbitKeepsWheelRollAndClampsPitch() {
    let pose: SIMD3<Float> = [-1.49, -0.035, 0.42]
    let dragging = StudioReelMotion.orbit(from: pose, displacement: CGSize(width: 50, height: 250))
    #expect(abs(dragging.x + 0.89) < 0.001)
    #expect(dragging.y == 1.45)
    #expect(dragging.z == pose.z)
    #expect(StudioReelMotion.orbit(from: pose, displacement: .zero) == pose)
}
