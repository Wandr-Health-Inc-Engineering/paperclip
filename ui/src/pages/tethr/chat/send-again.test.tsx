// @vitest-environment jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TethrChatRun } from "@/api/tethr";

const resendChatTurn = vi.fn(async () => ({ routeRunId: "r2", threadId: "t1" }));
vi.mock("@/api/tethr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/tethr")>();
  return { ...actual, tethrApi: { ...actual.tethrApi, resendChatTurn } };
});

const { SendAgain } = await import("./send-again");

const run = { id: "r1", threadId: "t1", status: "failed", cutOff: true, requestText: "Plan the launch", outputs: [], hops: [] } as unknown as TethrChatRun;

describe("a message a restart cut off", () => {
  let root: Root | null = null;
  let host: HTMLDivElement;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    host?.remove();
    resendChatTurn.mockClear();
  });
  const render = () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    act(() =>
      root!.render(
        <QueryClientProvider client={client}>
          <SendAgain companyId="c1" run={run} />
        </QueryClientProvider>,
      ),
    );
    return client;
  };
  /** Click, then let the request and the mutation's state settle. */
  const click = () =>
    act(async () => {
      host.querySelector("button")!.click();
      await new Promise((r) => setTimeout(r, 20));
    });

  it("says it was cut off and sends the same message again, once", async () => {
    const client = render();
    const refreshed = vi.spyOn(client, "invalidateQueries");
    expect(host.textContent).toContain("tethr restarted while it was working on this, so it was cut off.");
    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("Send again");
    await click();
    expect(resendChatTurn).toHaveBeenCalledWith("c1", "r1");
    expect(refreshed).toHaveBeenCalledWith({ queryKey: ["tethr", "c1", "chats", "t1", "runs"] });
    // Sent: the button can't send it a second time while the chat refreshes.
    expect(host.querySelector("button")!.disabled).toBe(true);
    await click();
    expect(resendChatTurn).toHaveBeenCalledTimes(1);
  });

  it("says the server's plain sentence when it couldn't be sent", async () => {
    resendChatTurn.mockRejectedValueOnce(new Error("This message was already sent again."));
    render();
    await click();
    expect(host.textContent).toContain("This message was already sent again.");
    expect(host.querySelector("button")!.disabled).toBe(false);
  });
});
