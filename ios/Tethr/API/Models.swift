import Foundation

// The shapes tethr's REST API returns (paperclip ui/src/api/tethr.ts). Fields the app
// doesn't need are left out; anything that may be missing or null is optional, so a
// newer server never breaks decoding.

struct Company: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var status: String?
    var issuePrefix: String?
}

struct Health: Codable {
    var status: String
    var version: String?
    var deploymentMode: String?
}

// MARK: Chat

struct ChatList: Codable {
    var mainThreadId: String
    var main: Activity
    var sideChats: [SideChat]

    struct Activity: Codable { var runCount: Int; var lastAt: String? }
}

struct SideChat: Codable, Identifiable, Hashable {
    var threadId: String
    var title: String
    var createdAt: String?
    var runCount: Int?
    var lastAt: String?
    var id: String { threadId }
}

struct Hop: Codable, Hashable {
    var layer: String?
    var actorTag: String?
    var decision: String?
    var reason: String?
    var at: String?
    var tool: String?
    var toolUseId: String?
    var status: String?
    var file: String?
}

struct Attachment: Codable, Hashable {
    var path: String
    var name: String
    var kind: String?
    var panelPath: String?
}

struct Output: Codable, Identifiable, Hashable {
    var id: String
    var title: String
    var status: String
    var sensitivity: String?
    var kind: String?
    var body: String?
    var createdAt: String?
    var from: String?
    var threadId: String?
    /// The turn that made it (its card shows there too).
    var routeRunId: String?
    var meta: OutputMeta?

    /// Still waiting on a person.
    var isPending: Bool { status == "gated" || status == "changes_requested" }
    /// Approved, but tethr couldn't apply it (the server then closes it as rejected).
    var couldNotApply: Bool { status == "rejected" && meta?.applyError != nil }
}

/// The few parts of an output's meta the app reads. Read leniently: meta holds many other things,
/// and a field of an unexpected shape must never make the whole list fail to decode.
struct OutputMeta: Codable, Hashable {
    var applyError: String?

    private enum Keys: String, CodingKey { case applyError }

    init(applyError: String? = nil) { self.applyError = applyError }

    init(from decoder: Decoder) throws {
        let c = try? decoder.container(keyedBy: Keys.self)
        applyError = (try? c?.decodeIfPresent(String.self, forKey: .applyError)) ?? nil
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Keys.self)
        try c.encodeIfPresent(applyError, forKey: .applyError)
    }
}

struct QuestionOption: Codable, Hashable {
    var label: String
    var description: String?
}

struct QuestionAnswer: Codable, Hashable {
    var choice: String?
    var comment: String?
    var by: String?
    var at: String?
    /// "card" (answered on the card) or "chat" (closed by a message you sent).
    var via: String?
}

struct Connection: Codable, Hashable { var key: String }

struct Question: Codable, Identifiable, Hashable {
    var id: String
    var threadId: String?
    var runId: String?
    var agentTag: String?
    var question: String
    var detail: String?
    var options: [QuestionOption]?
    var connection: Connection?
    var access: Bool?
    var status: String
    var answer: QuestionAnswer?
    var askedAt: String?
    var from: String?

    var isOpen: Bool { status == "open" }
}

struct ChecklistStep: Codable, Identifiable, Hashable {
    var id: String
    var `do`: String
    var detail: String?
    var copy: String?
    var done: Bool
}

struct Checklist: Codable, Identifiable, Hashable {
    var id: String
    var threadId: String?
    var runId: String?
    var agentTag: String?
    var title: String
    var why: String?
    var steps: [ChecklistStep]
    var status: String
    var from: String?

    var isOpen: Bool { status == "open" }
    var doneCount: Int { steps.filter(\.done).count }
}

struct RunNeedsYou: Codable, Hashable {
    var approvals: [Output]?
    var questions: [Question]?
    var checklists: [Checklist]?
}

struct ChatRun: Codable, Identifiable, Hashable {
    var id: String
    var requestText: String?
    var requestedByUserId: String?
    var invocationSource: String?
    var sourceKey: String?
    var threadId: String?
    var agentId: String?
    var status: String
    var hops: [Hop]?
    var resultText: String?
    var error: String?
    var llmProvider: String?
    var durationMs: Int?
    var createdAt: String
    var attachments: [Attachment]?
    var outputs: [Output]?
    var questions: [Question]?
    var checklists: [Checklist]?
    var needsYou: RunNeedsYou?
    var dismissed: Bool?

    static let terminal: Set<String> = ["done", "gated", "failed", "stopped"]
    var isFinished: Bool { ChatRun.terminal.contains(status) }
    /// Still going, as the web counts it: queued or running. (An old engine's or an
    /// unknown status never keeps the app polling fast or shows a Stop pill.)
    var isActive: Bool { status == "queued" || status == "running" }
    var isWaiting: Bool { status == "queued" }

    enum Kind { case person, system, agentReport, joined, idea, otherCard, study }
    var kind: Kind {
        switch sourceKey {
        case nil: return .person
        case "chat-system": return .system
        case "tethr-agent-report": return .agentReport
        case "tethr-agent-joined": return .joined
        case "tethr-idea": return .idea
        case "tethr-study-card": return .study
        case let key? where key.hasPrefix("tethr-"): return .otherCard
        default: return .person
        }
    }
}

struct SendResult: Codable {
    var routeRunId: String
    var threadId: String
}

struct UploadResult: Codable {
    var path: String
    var name: String
    var size: Int?
    var kind: String?
}

// MARK: Needs you

struct NeedsYou: Codable {
    var approvals: [Output]
    var questions: [Question]
    var connections: [Question]
    var checklists: [Checklist]
    var count: Int

    static let empty = NeedsYou(approvals: [], questions: [], connections: [], checklists: [], count: 0)
}

// MARK: Notifications

struct TethrNotification: Codable, Identifiable, Hashable {
    var id: String
    var kind: String
    var title: String
    var body: String?
    var href: String?
    var agentTag: String?
    var readAt: String?
    var createdAt: String
    var outputStatus: String?

    var isUnread: Bool { readAt == nil }
}

// MARK: Team

struct Schedule: Codable, Hashable {
    var cron: String?
    var words: String?
    var short: String?
    var nextRunAt: String?
}

struct Owner: Codable, Hashable {
    var memberId: String?
    var name: String
    var title: String?
}

struct LastReport: Codable, Hashable {
    var runId: String?
    var body: String
    var at: String
}

struct GoalRef: Codable, Hashable { var id: String; var title: String }

struct TeamAgent: Codable, Identifiable, Hashable {
    var agentId: String
    var tag: String
    var name: String
    var title: String?
    var mission: String?
    var icon: String?
    var threadId: String
    var paused: Bool
    var running: Bool
    var lead: Bool?
    var leadTag: String?
    var sandbox: Bool?
    var goal: GoalRef?
    var connectors: [String]?
    var schedule: Schedule?
    var owner: Owner?
    var ownerName: String?
    var runsToday: Int?
    var maxRunsPerDay: Int?
    var openTasks: Int?
    var waitingOnYou: Int
    var waitingFor: [String]?
    var lastReport: LastReport?
    var budgetMonthlyCents: Int?
    var spentMonthlyCents: Int?
    var skills: [String]?

    var id: String { tag }
}

struct Team: Codable {
    var agents: [TeamAgent]
}

struct Person: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var email: String?
    var position: String?
    var title: String?
    var role: String
    var status: String?
}

struct People: Codable {
    var people: [Person]
}

// MARK: Goals

struct MetricPoint: Codable, Hashable {
    var at: String
    var value: Double
    var note: String?
}

struct Metric: Codable, Identifiable, Hashable {
    var id: String
    var goalId: String?
    var name: String
    var unit: String
    var direction: String
    var source: String?
    var method: String?
    var baseline: Double?
    var baselineAt: String?
    var target: Double?
    var targetDate: String?
    var current: Double?
    var currentAt: String?
    var history: [MetricPoint]?
}

struct Goal: Codable, Identifiable, Hashable {
    var id: String
    var title: String
    var description: String?
    var status: String?
    var metrics: [Metric]?
}

struct Goals: Codable {
    var company: Goal?
    var goals: [Goal]
}

struct GrowthCounts: Codable {
    var open: Int
    var waitingOnYou: Int
    var pendingDecisions: Int?
    var doneThisWeek: Int
    var workflowsOn: Int?
    var workflowsTotal: Int?
}

struct Growth: Codable {
    var counts: GrowthCounts
}

// MARK: Drive

struct DriveEntry: Codable, Identifiable, Hashable {
    var name: String
    var kind: String
    var path: String
    var size: Int?
    var modifiedAt: String?
    var id: String { path }
    var isFolder: Bool { kind == "folder" }
}

struct DriveList: Codable { var entries: [DriveEntry] }

struct DriveFile: Codable {
    var kind: String
    var content: String?
    var ext: String?
    var size: Int?
}

// MARK: Memory

struct MemoryNote: Codable, Identifiable, Hashable {
    var id: String
    var target: String?
    var text: String
    var area: String?
    var savedBy: String?
    var pinned: Bool?
    var inCore: Bool?
    var status: String?
    var createdAt: String?
}

struct MemoryNotes: Codable {
    var notes: [MemoryNote]
    var counts: Counts
    struct Counts: Codable { var core: Int; var kept: Int; var retired: Int }
}

// MARK: Status

struct Throttle: Codable { var paused: Bool; var reason: String? }
