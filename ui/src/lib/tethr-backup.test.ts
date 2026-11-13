import { describe, expect, it } from "vitest";
import type { TethrBackupStatus, TethrLostStore } from "../api/tethr";
import { agoWords, backupTone, lastBackupLine, lastCopyLine, lostStoreLine } from "./tethr-backup";

const now = new Date("2026-11-12T18:00:00.000Z");
const status = (over: Partial<TethrBackupStatus> = {}): TethrBackupStatus => ({
  dir: "/data/backups",
  last: { file: "tethr-stores-20261112-173000.zip", at: "2026-11-12T17:30:00.000Z", sizeBytes: 2048 },
  copyDir: "/synced/tethr",
  lastCopy: { file: "tethr-stores-20261112-173000.zip", at: "2026-11-12T17:30:00.000Z", sizeBytes: 2048 },
  copyError: null,
  warning: null,
  ...over,
});
const lost: TethrLostStore = { name: "tethr-paused.json", at: "2026-11-12T15:00:00.000Z", copy: "tethr-paused.json.corrupt-1", reason: "it isn't a JSON object", meaning: "Until someone resumes them, the agents stay paused." };

describe("the Backups card's words", () => {
  it("says how long ago in plain words", () => {
    expect(agoWords("2026-11-12T17:59:40.000Z", now)).toBe("just now");
    expect(agoWords("2026-11-12T17:59:00.000Z", now)).toBe("1 minute ago");
    expect(agoWords("2026-11-12T17:30:00.000Z", now)).toBe("30 minutes ago");
    expect(agoWords("2026-11-12T15:00:00.000Z", now)).toBe("3 hours ago");
    expect(agoWords("2026-11-10T15:00:00.000Z", now)).toBe("2 days ago");
    expect(agoWords("2026-11-13T15:00:00.000Z", now)).toBe("just now");
  });

  it("names the last backup's time and place, and the copy off the computer", () => {
    expect(lastBackupLine(status(), now)).toBe("Last backup 30 minutes ago, in /data/backups");
    expect(lastBackupLine(status({ last: null }), now)).toBe("No backup yet. One is made every hour.");
    expect(lastCopyLine(status(), now)).toBe("Copied off this computer 30 minutes ago, to /synced/tethr");
    expect(lastCopyLine(status({ copyDir: null, lastCopy: null }), now)).toBeNull();
    expect(lastCopyLine(status({ lastCopy: null }), now)).toBeNull();
  });

  it("is ok only when a copy has left the computer and no store is lost", () => {
    expect(backupTone(status(), [])).toBe("ok");
    expect(backupTone(status({ warning: "Backups stay on this computer." }), [])).toBe("warn");
    expect(backupTone(status({ last: null }), [])).toBe("warn");
    expect(backupTone(status(), [lost])).toBe("bad");
  });

  it("says what a lost store means and where the unreadable file is kept", () => {
    expect(lostStoreLine(lost, now)).toBe(
      "tethr-paused.json couldn't be read 3 hours ago and nothing could restore it, so it started empty. Until someone resumes them, the agents stay paused. The unreadable file is kept as tethr-paused.json.corrupt-1.",
    );
    expect(lostStoreLine({ ...lost, meaning: null, copy: null }, now)).toBe(
      "tethr-paused.json couldn't be read 3 hours ago and nothing could restore it, so it started empty. Check that nothing you need is missing.",
    );
  });
});
