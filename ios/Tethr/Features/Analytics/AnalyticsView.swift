import Charts
import SwiftUI

/// The scorecard, as on the web's Analytics page: each goal's numbers with how far
/// they've come from their start toward the target, and whether they're on pace.
struct AnalyticsView: View {
    @Environment(AppModel.self) private var app
    @State private var goals: Goals?
    @State private var growth: Growth?
    @State private var error: String?
    /// The tiles have arrived once, leader first (a refresh doesn't replay them).
    @State private var arrived = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Page.sectionGap) {
                    PageTitle(title: "Analytics", subtitle: goals?.company?.title)
                    if let error { ErrorLine(message: error) { Task { await load() } } }
                    if let counts = growth?.counts {
                        ButtonRow(spacing: 10) {
                            // The same count as the Needs you badge (approvals, questions, connections, checklists).
                            CountTile(value: app.needsYouCount, label: "Needs you") {
                                Haptic.select.play()
                                app.tab = .needsYou
                            }
                            CountTile(value: counts.open, label: "Open tasks")
                            CountTile(value: counts.doneThisWeek, label: "Done this week")
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .staggered(0, shown: arrived)
                    }
                    if let goals {
                        let withMetrics = goals.goals.filter { !($0.metrics ?? []).isEmpty }
                        if withMetrics.isEmpty {
                            EmptyNote(title: "No numbers yet", detail: "tethr sets goals with you in the setup interview. Ask it in the chat to measure one.").card()
                        }
                        ForEach(Array(withMetrics.enumerated()), id: \.element.id) { index, goal in
                            VStack(alignment: .leading, spacing: 12) {
                                SectionHead(title: goal.title, trailing: nil)
                                ForEach(goal.metrics ?? []) { MetricTile(metric: $0) }
                            }
                            .staggered(index + 1, shown: arrived)
                        }
                    } else if error == nil {
                        Placeholder(bars: [0.5, 0.9, 0.7, 0.8]).padding(Page.cardPadding).card().transition(.swap)
                    }
                }
                .pageMargins()
                .onChange(of: goals != nil) { _, loaded in if loaded && !arrived { arrived = true } }
            }
            .refreshable { await load() }
            .dockRoom()
            .tethrGround()
            .toolbar(.hidden, for: .navigationBar)
            .statusBarScrim()
        }
        .task { await load() }
    }

    private func load() async {
        guard let backend = app.backend else { return }
        do {
            async let g = backend.goals()
            async let gr = try? backend.growth()
            goals = try await g
            growth = await gr
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct CountTile: View {
    var value: Int
    var label: String
    var tap: (() -> Void)?

    var body: some View {
        if let tap {
            // Pressed like every control (principle 7).
            Button(action: tap) { tile }.buttonStyle(.pressable(.select))
        } else {
            tile
        }
    }

    private var tile: some View {
        VStack(alignment: .leading, spacing: 6) {
            RollingNumber(value).figureFont(.tile).foregroundStyle(Ink.text)
            // Every label the same size: it wraps rather than shrinking.
            Text(label).font(Typo.caption).foregroundStyle(Ink.text2).lineLimit(2).fixedSize(horizontal: false, vertical: true)
        }
        // Tiles in a row share one height, whatever wraps.
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .card(radius: Radius.card)
        // The word, then the number ("Open tasks, 3").
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue("\(value)")
    }
}

/// Where a metric stands: on pace, behind, or at target.
enum Pace {
    case atTarget, onTrack, behind, noTarget, noBaseline, unknown

    static func of(_ m: Metric, now: Date = Date()) -> Pace {
        guard let current = m.current else { return .unknown }
        guard let target = m.target else { return .noTarget }
        let up = m.direction != "down"
        if up ? current >= target : current <= target { return .atTarget }
        guard let baseline = m.baseline else { return .noBaseline }
        var expected = baseline + (target - baseline) * 0.5
        if let start = When.date(m.baselineAt), let end = When.date(m.targetDate), end > start {
            let f = min(max(now.timeIntervalSince(start) / end.timeIntervalSince(start), 0), 1)
            expected = baseline + (target - baseline) * f
        }
        return (up ? current >= expected : current <= expected) ? .onTrack : .behind
    }

    var words: String {
        switch self {
        case .atTarget: "At target"
        case .onTrack: "On track"
        case .behind: "Behind"
        case .noTarget: "No target yet"
        case .noBaseline: "No starting point yet"
        case .unknown: "Not measured yet"
        }
    }

    var tone: Tone {
        switch self {
        case .atTarget, .onTrack: .ok
        case .behind: .warn
        case .noTarget, .noBaseline, .unknown: .idle
        }
    }
}

/// One number on the scorecard. The first time it shows, the figure rolls up from where it started,
/// the meter fills from the start toward the target, and the trend line draws left to right, once.
/// Touch the trend and a tag follows your finger with each point's value.
struct MetricTile: View {
    var metric: Metric
    /// The history, parsed once: a chart that is touched reads it for every mark and every move.
    private let points: [(date: Date, value: Double)]
    @State private var showMethod = false
    /// The first showing has played (it doesn't replay when the tab comes back).
    @State private var played = false
    /// How much of the trend line is drawn (0 to 1).
    @State private var drawn: CGFloat = 0
    @State private var picked: Date?
    @Environment(\.motionMode) private var mode

    init(metric: Metric) {
        self.metric = metric
        // Only finite values: a NaN from anywhere would make the chart's range invalid.
        points = (metric.history ?? []).compactMap { point in
            guard point.value.isFinite, let date = When.date(point.at) else { return nil }
            return (date, point.value)
        }
    }

    private var progress: Double {
        guard let b = metric.baseline, let t = metric.target, let c = metric.current, t != b else { return 0 }
        return min(max((c - b) / (t - b), 0), 1)
    }

    private var change: String? {
        guard let b = metric.baseline, let c = metric.current, b != 0 else { return nil }
        let pct = (c - b) / abs(b) * 100
        return String(format: "%@%.0f%% since start", pct >= 0 ? "+" : "", pct)
    }

    /// Before the first showing plays, the figure stands at its start.
    private var figure: Double? { played ? metric.current : (metric.baseline ?? metric.current) }

    private var pickedPoint: (date: Date, value: Double)? {
        guard let picked else { return nil }
        return points.min { abs($0.date.timeIntervalSince(picked)) < abs($1.date.timeIntervalSince(picked)) }
    }

    private var figureText: some View {
        RollingNumber(Num.metric(figure, unit: metric.unit), value: figure ?? 0)
            .figureFont(.metric).foregroundStyle(Ink.text)
            .accessibilityLabel(Num.spokenMetric(metric.current, unit: metric.unit))
    }

    private var startWords: String { "Start \(Num.metric(metric.baseline, unit: metric.unit))" }

    private var targetWords: String {
        "Target \(Num.metric(metric.target, unit: metric.unit))" + (When.date(metric.targetDate).map { " by \($0.formatted(.dateTime.month(.abbreviated).day()))" } ?? "")
    }

    var body: some View {
        let pace = Pace.of(metric)
        VStack(alignment: .leading, spacing: 14) {
            KindLine(tone: pace.tone, text: metric.name, trailing: pace.words)
            // The figure never breaks across lines: beside its change while both fit, else the change
            // goes under it (large text sizes).
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .lastTextBaseline, spacing: 10) {
                    figureText.fixedSize()
                    if let change { Text(change).font(Typo.caption).foregroundStyle(Ink.text3).fixedSize() }
                }
                VStack(alignment: .leading, spacing: 4) {
                    figureText.lineLimit(1).minimumScaleFactor(0.6)
                    if let change { Text(change).font(Typo.caption).foregroundStyle(Ink.text3) }
                }
            }
            if points.count > 1 { trend }
            if metric.target != nil {
                VStack(alignment: .leading, spacing: 6) {
                    Meter(progress: played ? progress : 0)
                    // Start and target at either end while they fit; one above the other when they don't.
                    ViewThatFits(in: .horizontal) {
                        HStack {
                            Text(startWords).fixedSize()
                            Spacer(minLength: 12)
                            Text(targetWords).fixedSize()
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(startWords)
                            Text(targetWords)
                        }
                    }
                    .font(Typo.caption.monospacedDigit())
                    .foregroundStyle(Ink.text3)
                    .accessibilityElement(children: .ignore)
                    .accessibilityAddTraits(.isStaticText)
                    .accessibilityLabel("Started at \(Num.spokenMetric(metric.baseline, unit: metric.unit)), target \(Num.spokenMetric(metric.target, unit: metric.unit))" + (When.date(metric.targetDate).map { " by \($0.formatted(.dateTime.month(.wide).day()))" } ?? ""))
                }
            }
            if let method = metric.method, !method.isEmpty {
                // The control keeps its name; what it shows opens under it (VoiceOver hears
                // "How it's measured, shown", then the method).
                Button("How it's measured") { withMotion(Motion.move, mode) { showMethod.toggle() } }
                    .font(Typo.caption)
                    .foregroundStyle(Ink.text3)
                    .buttonStyle(.plain)
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                    .padding(.vertical, -12)
                    .accessibilityValue(showMethod ? "Shown" : "Hidden")
                if showMethod {
                    Text(method).font(Typo.caption).foregroundStyle(Ink.text2).fixedSize(horizontal: false, vertical: true)
                        .transition(.rise(.small))
                }
            }
        }
        .padding(Page.cardPadding)
        .card()
        .onAppear {
            guard !played else { return }
            withMotion(Motion.snap, mode) { played = true }
            withMotion(Motion.drawLong, mode) { drawn = 1 }
        }
    }

    private var trend: some View {
        let values = points.map(\.value)
        let low = values.min() ?? 0
        let high = values.max() ?? 1
        let pad = max((high - low) * 0.15, 0.5)
        let pickedPoint = pickedPoint
        return Chart(Array(points.enumerated()), id: \.offset) { _, point in
            AreaMark(x: .value("When", point.date), yStart: .value("Low", low - pad), yEnd: .value("Value", point.value))
                .interpolationMethod(.monotone)
                .foregroundStyle(Ink.chartFill)
            LineMark(x: .value("When", point.date), y: .value("Value", point.value))
                .interpolationMethod(.monotone)
                .foregroundStyle(Ink.text)
                .lineStyle(StrokeStyle(lineWidth: 1.5))
            if let p = pickedPoint, p.date == point.date {
                PointMark(x: .value("When", p.date), y: .value("Value", p.value))
                    .foregroundStyle(Ink.text)
                    .symbolSize(36)
                    .annotation(position: .top, spacing: 6) {
                        Text(Num.metric(p.value, unit: metric.unit))
                            .font(Typo.caption.monospacedDigit())
                            .foregroundStyle(Ink.onPrimary)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(Ink.primary, in: Capsule())
                    }
            }
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartYScale(domain: (low - pad)...(high + pad))
        .chartXSelection(value: $picked)
        .frame(height: 56)
        // Drawn left to right the first time it shows.
        .mask(alignment: .leading) {
            GeometryReader { g in Rectangle().frame(width: g.size.width * drawn) }
        }
        .onChange(of: pickedPoint?.date) { _, date in if date != nil { Haptic.select.play() } }
        .accessibilityLabel("Trend for \(metric.name)")
    }
}
