import Foundation

/// The demo company's starting state. Invented throughout: no real people, customers
/// or numbers. Marketing work only.
enum DemoSeed {
    struct Seed {
        var runs: [ChatRun]
        var sideChats: [SideChat]
        var agents: [TeamAgent]
        var notifications: [TethrNotification]
        var memory: [MemoryNote]
    }

    static func ago(_ minutes: Double) -> String { iso(Date().addingTimeInterval(-minutes * 60)) }

    static let people: [Person] = [
        Person(id: "p1", name: "Avery Chen", email: "avery@juniper.example", position: "founder", title: "Founder", role: "admin", status: "active"),
        Person(id: "p2", name: "Sam Ortiz", email: "sam@juniper.example", position: "growth", title: "Head of growth", role: "member", status: "active"),
        Person(id: "p3", name: "Riley Park", email: "riley@juniper.example", position: "cto", title: "CTO", role: "member", status: "active"),
    ]

    static func make(mainThread: String) -> Seed {
        let paidThread = "00000000-0000-4000-8000-0000000000a1"
        let sideA = "00000000-0000-4000-8000-0000000000b1"
        let sideB = "00000000-0000-4000-8000-0000000000b2"

        let agents: [TeamAgent] = [
            TeamAgent(agentId: "a1", tag: "@paid-search", name: "Paid Search", title: "Search ads lead", mission: "Run search ads on the travel-prep terms that bring customers at the lowest cost.", icon: "target", threadId: paidThread, paused: false, running: false, lead: true, leadTag: nil, goal: GoalRef(id: "g1", title: "New customers"), connectors: ["Google Ads"], schedule: Schedule(words: "every Monday at 9:00 am", short: "Mondays 9:00 am", nextRunAt: iso(nextMonday())), owner: Owner(name: "Sam Ortiz", title: "Head of growth"), runsToday: 1, maxRunsPerDay: 4, openTasks: 1, waitingOnYou: 0, waitingFor: nil, lastReport: LastReport(runId: "r-report", body: "Paused 3 search terms that spent $140 with no sign-ups. Cost per new customer is down to $31 from $38.", at: ago(95)), budgetMonthlyCents: 3000, spentMonthlyCents: 840, skills: ["search-terms-review", "budget-pacing"]),
            TeamAgent(agentId: "a2", tag: "@keywords", name: "Keywords", title: "Keyword research", mission: "Find the searches people make before a trip.", icon: "search", threadId: "00000000-0000-4000-8000-0000000000a2", paused: false, running: false, lead: false, leadTag: "@paid-search", connectors: ["Google Ads"], schedule: nil, owner: Owner(name: "Sam Ortiz"), runsToday: 0, maxRunsPerDay: 3, openTasks: 0, waitingOnYou: 0, lastReport: LastReport(body: "Found 42 spring travel terms; 9 worth testing.", at: ago(60 * 26)), budgetMonthlyCents: 1000, spentMonthlyCents: 210),
            TeamAgent(agentId: "a3", tag: "@ad-copy", name: "Ad Copy", title: "Ad writer", mission: "Write and test ad copy for search and social.", icon: "sparkles", threadId: "00000000-0000-4000-8000-0000000000a3", paused: false, running: false, lead: false, leadTag: "@paid-search", connectors: ["Google Ads", "Meta Ads"], schedule: nil, owner: Owner(name: "Sam Ortiz"), runsToday: 0, maxRunsPerDay: 3, openTasks: 1, waitingOnYou: 1, waitingFor: ["Meta Ads"], lastReport: nil, budgetMonthlyCents: 1000, spentMonthlyCents: 0),
            TeamAgent(agentId: "a4", tag: "@content", name: "Content", title: "Blog writer", mission: "Write two practical travel-prep guides a week for search.", icon: "message-square", threadId: "00000000-0000-4000-8000-0000000000a4", paused: false, running: false, lead: false, leadTag: nil, goal: GoalRef(id: "g1", title: "New customers"), connectors: ["Google Drive"], schedule: Schedule(words: "Tuesdays and Thursdays at 10:00 am", short: "Tue and Thu 10:00 am", nextRunAt: iso(Date().addingTimeInterval(60 * 60 * 20))), owner: Owner(name: "Avery Chen", title: "Founder"), runsToday: 0, maxRunsPerDay: 2, openTasks: 0, waitingOnYou: 0, lastReport: LastReport(body: "Published draft: Packing a travel health kit for a two-week trip.", at: ago(60 * 30)), budgetMonthlyCents: 1500, spentMonthlyCents: 460),
            TeamAgent(agentId: "a5", tag: "@sage", name: "Sage", title: "Learner", mission: "Study what the team needs and turn it into skills.", icon: "brain", threadId: "00000000-0000-4000-8000-0000000000a5", paused: true, running: false, lead: false, leadTag: nil, sandbox: true, connectors: [], schedule: Schedule(words: "weekdays at 9:00 am", short: "Weekdays 9:00 am"), owner: Owner(name: "Avery Chen"), runsToday: 0, maxRunsPerDay: 2, openTasks: 0, waitingOnYou: 0, lastReport: LastReport(body: "Learned: pacing a small search budget across a month.", at: ago(60 * 50)), budgetMonthlyCents: 1000, spentMonthlyCents: 120),
        ]

        var runs: [ChatRun] = []
        runs.append(ChatRun(id: "r1", requestText: "What should we focus on this week?", requestedByUserId: "you", invocationSource: "chat", sourceKey: nil, threadId: mainThread, status: "done",
                            hops: [Hop(layer: "tool", actorTag: "tethr", decision: "Reading the goals", status: "ok"), Hop(layer: "tool", actorTag: "Google Ads", decision: "Pulling last month's search terms", status: "ok")],
                            resultText: """
                            **Put this week into search: it brings 4 in 10 new customers at the lowest cost.** About 25 more customers a month if the spring terms hold.

                            | Option | Gain a month | Cost | Confidence |
                            |---|---|---|---|
                            | More search budget | ~25 customers | $600 | High |
                            | Two new blog guides | ~8 customers | 4 hours | Medium |
                            | Partner outreach | ~3 customers | 6 hours | Low |

                            I've asked @paid-search to review last month's search terms first, so the extra budget doesn't go to terms that never convert.
                            """, llmProvider: "demo", durationMs: 14200, createdAt: ago(60 * 3)))
        runs.append(ChatRun(id: "r-report", requestText: "Search terms review: 3 wasted terms paused", sourceKey: "tethr-agent-report", threadId: mainThread, agentId: "a1", status: "done",
                            resultText: "Paused 3 search terms that spent $140 with no sign-ups. Cost per new customer is down to $31 from $38.\n\n- Paused: \"free travel vaccines\", \"travel clinic jobs\", \"malaria map\"\n- Kept and raised bids on the 5 terms that convert best\n- Next: draft the spring budget change for your approval",
                            createdAt: ago(95)))
        runs.append(ChatRun(id: "r2", requestText: "How should we start the spring campaign?", requestedByUserId: "you", invocationSource: "chat", sourceKey: nil, threadId: mainThread, status: "done",
                            hops: [Hop(layer: "tool", actorTag: "tethr", decision: "Reading the plan", status: "ok")],
                            resultText: "Spring trips book from late January, so I'd start in two weeks. One thing I need from you first: the starting budget. I've put the choice in a card below.",
                            createdAt: ago(40),
                            questions: [Question(id: "q1", threadId: mainThread, runId: "r2", agentTag: nil, question: "Which monthly budget should the spring search campaign start with?", detail: "It runs 8 weeks. You can change it any time; spending above this always asks you first.", options: [QuestionOption(label: "$1,500", description: "Test the top 5 terms"), QuestionOption(label: "$3,000", description: "Top 5 terms plus 4 new ones"), QuestionOption(label: "$5,000", description: "Everything that tested well")], status: "open", askedAt: ago(40))]))
        runs.append(ChatRun(id: "r3", requestText: "Can you see which searches bring people to the site?", requestedByUserId: "you", invocationSource: "chat", sourceKey: nil, threadId: mainThread, status: "done",
                            resultText: "Not yet: that's in Google Search Console, which isn't connected. It takes about two minutes; the steps are below.",
                            createdAt: ago(18),
                            checklists: [Checklist(id: "c1", threadId: mainThread, agentTag: nil, title: "Connect Google Search Console", why: "So tethr can see which searches bring people to the site.", steps: [
                                ChecklistStep(id: "s1", do: "Open Search Console and pick the site", detail: "search.google.com/search-console", copy: nil, done: true),
                                ChecklistStep(id: "s2", do: "Settings, then Users and permissions, then Add user", detail: nil, copy: "tethr-reader@juniper.example", done: false),
                                ChecklistStep(id: "s3", do: "Give it Restricted access and save", detail: "Restricted can read reports and change nothing.", copy: nil, done: false),
                            ], status: "open")]))

        // A sub-agent's question: it needs Meta Ads.
        runs.append(ChatRun(id: "r-adcopy", requestText: "Ad copy needs Meta Ads", sourceKey: "tethr-agent-report", threadId: mainThread, agentId: "a3", status: "done",
                            resultText: "I can write the search ads now, but testing the same copy on Instagram needs Meta Ads connected.",
                            createdAt: ago(12),
                            questions: [Question(id: "q2", threadId: mainThread, runId: "r-adcopy", agentTag: "@ad-copy", question: "@ad-copy needs Meta Ads to test copy on Instagram.", detail: "Connect it in Integrations, or let it carry on with search only.", options: nil, connection: Connection(key: "meta_ads"), access: false, status: "open", askedAt: ago(12))]))

        runs.append(ChatRun(id: "r-side1", requestText: "Draft a one-page brief for the spring campaign", requestedByUserId: "you", invocationSource: "chat", threadId: sideA, status: "done",
                            hops: [Hop(layer: "tool", actorTag: "tethr", decision: "Writing files/plans/spring-brief.md", status: "ok", file: "tethr/files/plans/spring-brief.md")],
                            resultText: "The brief is in **files/plans/spring-brief.md**. The short version: 8 weeks, search first, two guides a week behind it, and one number to watch (cost per new customer under $35).",
                            createdAt: ago(60 * 26)))
        runs.append(ChatRun(id: "r-side2", requestText: "Ideas for the pricing page", requestedByUserId: "you", invocationSource: "chat", threadId: sideB, status: "done",
                            resultText: "Three ideas, smallest first:\n\n1. Put the price next to the button, not below the fold.\n2. Say what's included in one line.\n3. Add the two questions people ask most, answered in a sentence each.",
                            createdAt: ago(60 * 50)))
        runs.append(ChatRun(id: "r-paid1", requestText: "Task WD-12: review last month's search terms", sourceKey: "chat-system", threadId: paidThread, status: "done",
                            hops: [Hop(layer: "tool", actorTag: "Google Ads", decision: "Reading search terms", status: "ok")],
                            resultText: "Report: Paused 3 search terms that spent $140 with no sign-ups. Cost per new customer is down to $31 from $38.",
                            createdAt: ago(100)))

        let notifications = [
            TethrNotification(id: "n1", kind: "run", title: "@paid-search: Search terms review: 3 wasted terms paused", body: nil, href: "/chat?focus=r-report", agentTag: "@paid-search", readAt: nil, createdAt: ago(95)),
            TethrNotification(id: "n2", kind: "approval", title: "@ad-copy is waiting on a connection: Meta Ads", body: nil, href: "/chat?focus=r-adcopy", agentTag: "@ad-copy", readAt: nil, createdAt: ago(12)),
            TethrNotification(id: "n3", kind: "goal", title: "New customers: on pace for 200 by March", body: "158 this month, up from 120 at the start.", href: nil, agentTag: nil, readAt: ago(60 * 20), createdAt: ago(60 * 22)),
            TethrNotification(id: "n4", kind: "lesson", title: "Sage learned: pacing a small search budget", body: nil, href: nil, agentTag: "@sage", readAt: ago(60 * 40), createdAt: ago(60 * 50)),
        ]

        let memory = [
            MemoryNote(id: "m1", target: "company", text: "Search ads bring about 4 in 10 new customers; cost per new customer target is under $35.", area: "paid-ads", savedBy: "@tethr", pinned: true, inCore: true, status: "active", createdAt: ago(60 * 24 * 6)),
            MemoryNote(id: "m2", target: "company", text: "Spring trips book from late January; start seasonal campaigns two weeks before.", area: "positioning", savedBy: "Avery Chen", pinned: false, inCore: true, status: "active", createdAt: ago(60 * 24 * 4)),
            MemoryNote(id: "m3", target: "people", text: "Sam owns paid channels; send ad approvals to Sam.", area: nil, savedBy: "Avery Chen", pinned: false, inCore: true, status: "active", createdAt: ago(60 * 24 * 3)),
            MemoryNote(id: "m4", target: "company", text: "Partners bring about one customer a month so far; not a priority until search is maxed.", area: "partnerships", savedBy: "@tethr", pinned: false, inCore: false, status: "active", createdAt: ago(60 * 24 * 2)),
        ]

        return Seed(
            runs: runs,
            sideChats: [SideChat(threadId: sideA, title: "Spring campaign brief", createdAt: ago(60 * 26)), SideChat(threadId: sideB, title: "Pricing page ideas", createdAt: ago(60 * 50))],
            agents: agents,
            notifications: notifications,
            memory: memory
        )
    }

    static func nextMonday() -> Date {
        let cal = Calendar.current
        var comps = DateComponents()
        comps.weekday = 2
        comps.hour = 9
        return cal.nextDate(after: Date(), matching: comps, matchingPolicy: .nextTime) ?? Date()
    }

    static func history(from start: Double, to end: Double, points: Int) -> [MetricPoint] {
        (0..<points).map { i in
            let f = Double(i) / Double(max(points - 1, 1))
            let wobble = sin(Double(i) * 1.7) * (end - start) * 0.06
            return MetricPoint(at: iso(Date().addingTimeInterval(-Double(points - 1 - i) * 7 * 86400)), value: (start + (end - start) * f + wobble).rounded())
        }
    }

    static let goals = Goals(
        company: Goal(id: "g0", title: "Juniper & Co.: grow with a small team", description: nil, status: "active", metrics: nil),
        goals: [
            Goal(id: "g1", title: "New customers", status: "active", metrics: [
                Metric(id: "mt1", goalId: "g1", name: "New customers per month", unit: "count", direction: "up", source: "stripe", method: "First-time paying customers in the calendar month, from Stripe.", baseline: 120, baselineAt: iso(Date().addingTimeInterval(-70 * 86400)), target: 200, targetDate: iso(Date().addingTimeInterval(120 * 86400)), current: 158, currentAt: iso(Date()), history: history(from: 120, to: 158, points: 10)),
            ]),
            Goal(id: "g2", title: "Revenue", status: "active", metrics: [
                Metric(id: "mt2", goalId: "g2", name: "Monthly revenue", unit: "usd", direction: "up", source: "stripe", method: "Net revenue in the calendar month.", baseline: 42000, target: 60000, targetDate: iso(Date().addingTimeInterval(120 * 86400)), current: 51800, currentAt: iso(Date()), history: history(from: 42000, to: 51800, points: 10)),
                Metric(id: "mt3", goalId: "g2", name: "Cost per new customer", unit: "usd", direction: "down", source: "google_ads", method: "Ad spend divided by new customers from ads.", baseline: 38, target: 30, current: 31, currentAt: iso(Date()), history: history(from: 38, to: 31, points: 10)),
            ]),
            Goal(id: "g3", title: "Partnerships", status: "active", metrics: [
                Metric(id: "mt4", goalId: "g3", name: "Active partners", unit: "count", direction: "up", source: "manual", method: "Partners who sent at least one customer this quarter.", baseline: 2, target: 6, current: 3, currentAt: iso(Date()), history: history(from: 2, to: 3, points: 6)),
            ]),
        ]
    )

    static let drive: [String: [DriveEntry]] = [
        "": [
            DriveEntry(name: "00 Inbox", kind: "folder", path: "00 Inbox"),
            DriveEntry(name: "01 Briefs", kind: "folder", path: "01 Briefs"),
            DriveEntry(name: "02 Documents", kind: "folder", path: "02 Documents"),
            DriveEntry(name: "tethr", kind: "folder", path: "tethr"),
        ],
        "00 Inbox": [],
        "01 Briefs": [DriveEntry(name: "Weekly plan.md", kind: "file", path: "01 Briefs/Weekly plan.md", size: 812, modifiedAt: ago(60 * 3))],
        "02 Documents": [DriveEntry(name: "Search terms review.md", kind: "file", path: "02 Documents/Search terms review.md", size: 640, modifiedAt: ago(95))],
        "tethr": [DriveEntry(name: "files", kind: "folder", path: "tethr/files")],
        "tethr/files": [DriveEntry(name: "plans", kind: "folder", path: "tethr/files/plans")],
        "tethr/files/plans": [DriveEntry(name: "spring-brief.md", kind: "file", path: "tethr/files/plans/spring-brief.md", size: 1204, modifiedAt: ago(60 * 26))],
    ]

    static let files: [String: String] = [
        "01 Briefs/Weekly plan.md": "# Weekly plan\n\n**Focus: search.** It brings 4 in 10 new customers at the lowest cost.\n\n## This week\n\n- Review last month's search terms in [Google Ads](https://ads.google.com) (@paid-search)\n- Two guides: travel health kit, jet lag basics (@content)\n- Decide the spring budget (you)\n",
        "02 Documents/Search terms review.md": "# Search terms review\n\nPaused 3 terms that spent $140 with no sign-ups.\n\n| Term | Spend | Sign-ups |\n|---|---|---|\n| free travel vaccines | $61 | 0 |\n| travel clinic jobs | $44 | 0 |\n| malaria map | $35 | 0 |\n\nCost per new customer: $31 (was $38).\n",
        "tethr/files/plans/spring-brief.md": "# Spring campaign brief\n\n**8 weeks, search first.** Starts two weeks before spring bookings peak.\n\n## What we run\n\n1. Search ads on the top travel-prep terms (@paid-search)\n2. Two guides a week behind them (@content)\n3. One number to watch: cost per new customer under $35\n\n## What we need\n\n- The starting budget (a card in the chat)\n- Search Console connected\n",
    ]
}
