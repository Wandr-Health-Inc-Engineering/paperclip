import SwiftUI

/// Signature moment 1, the mark wakes: the nebula you watch at launch travels to its place as the
/// chat's avatar when tethr answers, so one mark is on screen from launch to the chat. While it
/// travels the real avatar is hidden; when it lands the avatar shows in the same place.
///
/// Only from launch to the main chat, and only in full motion (calm: the screens crossfade and the
/// avatar is simply there). A chat that never shows its avatar (another tab, a slow load) lets the
/// mark go after a few seconds.
@MainActor
@Observable
final class MarkFlight {
    enum Stage { case idle, waiting, flying, landed }

    private(set) var stage: Stage = .idle
    /// Where the launch mark sits and where the chat's avatar sits, on screen.
    private(set) var source: CGRect = .zero
    private(set) var target: CGRect = .zero
    /// 0 on the launch mark, 1 on the avatar.
    private(set) var progress: Double = 0
    @ObservationIgnored private var giveUp: Task<Void, Never>?

    /// The travelling mark stands in for the avatar.
    var isActive: Bool { stage == .waiting || stage == .flying }

    func launchMark(at frame: CGRect) {
        if stage == .idle { source = frame }
    }

    /// tethr answered: the mark waits where it is for the avatar to appear.
    func begin(_ mode: MotionMode) {
        guard stage == .idle else { return }
        guard mode == .full, !source.isEmpty else { stage = .landed; return }
        stage = .waiting
        giveUp = Task { [weak self] in
            try? await Task.sleep(for: .seconds(3)) // timer: no avatar after 3 s, let the mark go
            guard !Task.isCancelled else { return }
            self?.cancel(mode)
        }
    }

    /// The chat's avatar is laid out: the mark travels to it (or follows it, if it moved).
    func avatar(at frame: CGRect, _ mode: MotionMode) {
        guard !frame.isEmpty else { return }
        switch stage {
        case .waiting:
            target = frame
            stage = .flying
            // The give-up timer keeps running: if the flight's end never comes (the screen went
            // away mid-flight), the mark still lets go and the avatar shows.
            withMotion(Motion.settle, mode) { progress = 1 } completion: { [weak self] in self?.land() }
        case .flying:
            target = frame
        default:
            break
        }
    }

    /// Something else came first (another tab, the drawer): the mark fades where it is.
    func cancel(_ mode: MotionMode) {
        guard isActive else { return }
        giveUp?.cancel()
        withMotion(Motion.fadeFast, mode) { stage = .landed }
    }

    private func land() {
        guard stage == .flying else { return }
        giveUp?.cancel()
        stage = .landed
    }
}

/// The travelling mark, drawn over everything at launch. It reads the flight's frames in screen
/// coordinates, so it sits in a layer that ignores the safe area.
struct FlyingMark: View {
    var flight: MarkFlight

    var body: some View {
        let from = flight.source, to = flight.target.isEmpty ? flight.source : flight.target
        let p = CGFloat(flight.progress)
        let scale: CGFloat = 1 + (to.width / max(from.width, 1) - 1) * p
        Color.clear
            .overlay(alignment: .topLeading) {
                // Still once it moves: the turning stops as it settles into the avatar.
                Nebula(size: from.width, animating: flight.stage == .waiting)
                    .scaleEffect(scale)
                    .position(x: from.midX + (to.midX - from.midX) * p, y: from.midY + (to.midY - from.midY) * p)
            }
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .transition(.opacity)
    }
}

extension View {
    /// The launch mark: tells the flight where it starts.
    func launchMark(_ flight: MarkFlight?) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { flight?.launchMark(at: $0) }
    }

    /// The chat's avatar: where the flight lands. Hidden while the travelling mark stands in for it.
    func markLanding(_ flight: MarkFlight?, _ mode: MotionMode) -> some View {
        self
            .opacity(flight?.isActive == true ? 0 : 1)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { flight?.avatar(at: $0, mode) }
    }
}
