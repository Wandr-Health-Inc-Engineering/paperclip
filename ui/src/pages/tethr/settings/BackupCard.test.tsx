// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrBackupStatus, TethrLostStore } from "@/api/tethr";
import { ApiError } from "@/api/client";

const onDisk: TethrBackupStatus = {
  dir: "/data/backups",
  last: { file: "tethr-stores-20261112-173000.zip", at: new Date(Date.now() - 30 * 60 * 1000).toISOString(), sizeBytes: 2048 },
  copyDir: null,
  lastCopy: null,
  copyError: null,
  warning: "Backups stay on this computer. Set TETHR_BACKUP_COPY_DIR to a synced folder so a copy leaves it.",
};
const lostPause: TethrLostStore = { name: "tethr-paused.json", at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(), copy: "tethr-paused.json.corrupt-1", reason: "it isn't a JSON object", meaning: "Until someone resumes them, the agents stay paused." };

const backupStatus = vi.fn(async (): Promise<TethrBackupStatus> => onDisk);
const runBackup = vi.fn(async (): Promise<TethrBackupStatus> => ({ ...onDisk, last: { ...onDisk.last!, at: new Date().toISOString() } }));
const lostStores = vi.fn(async (): Promise<{ lost: TethrLostStore[] }> => ({ lost: [] }));
const clearLostStore = vi.fn(async () => ({ cleared: true }));
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, backupStatus, runBackup, lostStores, clearLostStore } };
});

const { BackupCard } = await import("./BackupCard");

describe("the Backups card", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    vi.clearAllMocks();
  });
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  const render = async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <BackupCard companyId="c1" />
        </QueryClientProvider>,
      ),
    );
    await settle();
  };
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);

  it("shows the last backup's time and place, warns that nothing left the computer, and backs up on demand", async () => {
    await render();
    expect(host.textContent).toContain("Last backup 30 minutes ago, in /data/backups");
    expect(host.textContent).toContain("Backups stay on this computer.");
    expect(host.textContent).not.toContain("Copied off this computer");
    await act(async () => button("Back up now")!.click());
    await settle();
    expect(runBackup).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Last backup just now, in /data/backups");
  });

  it("names the copy off the computer once there is one", async () => {
    backupStatus.mockResolvedValueOnce({ ...onDisk, copyDir: "/synced/tethr", lastCopy: onDisk.last, warning: null });
    await render();
    expect(host.textContent).toContain("Copied off this computer 30 minutes ago, to /synced/tethr");
    expect(host.textContent).not.toContain("stay on this computer");
  });

  it("lists a store that couldn't be read and clears it only after a second tap", async () => {
    lostStores.mockResolvedValueOnce({ lost: [lostPause] });
    await render();
    expect(host.textContent).toContain("tethr-paused.json couldn't be read 3 hours ago");
    expect(host.textContent).toContain("the agents stay paused");
    await act(async () => button("I've checked, carry on")!.click());
    expect(clearLostStore).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Carry on without it?");
    await act(async () => button("Yes, carry on")!.click());
    await settle();
    expect(clearLostStore).toHaveBeenCalledWith("c1", "tethr-paused.json");
    expect(host.textContent).not.toContain("couldn't be read");
  });

  it("isn't shown to someone who isn't an instance admin", async () => {
    backupStatus.mockRejectedValueOnce(new ApiError("Only an instance admin can do this.", 403, null));
    lostStores.mockRejectedValueOnce(new ApiError("Only an instance admin can do this.", 403, null));
    await render();
    expect(host.textContent).toBe("");
  });

  it("says so plainly when the backups can't be read, or a store can't be cleared", async () => {
    backupStatus.mockRejectedValueOnce(new ApiError("Request failed: 500", 500, null));
    await render();
    expect(host.textContent).toContain("When tethr last backed up couldn't be read.");
    act(() => root?.unmount());
    host.remove();
    // Still lost after the failed clear: the refresh lists it again.
    lostStores.mockResolvedValueOnce({ lost: [lostPause] }).mockResolvedValueOnce({ lost: [lostPause] });
    clearLostStore.mockRejectedValueOnce(new Error("The store is still unreadable."));
    await render();
    await act(async () => button("I've checked, carry on")!.click());
    await act(async () => button("Yes, carry on")!.click());
    await settle();
    expect(host.textContent).toContain("That didn't clear: The store is still unreadable.");
    act(() => root?.unmount());
    host.remove();
    lostStores.mockRejectedValueOnce(new ApiError("Request failed: 500", 500, null));
    await render();
    expect(host.textContent).toContain("Last backup 30 minutes ago");
    expect(host.textContent).toContain("Couldn't check for a store tethr failed to read.");
  });
});
