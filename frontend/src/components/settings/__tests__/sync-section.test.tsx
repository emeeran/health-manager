import { fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../../lib/i18n";
import { SyncSection, fill } from "../sync-section";

const PEER = {
  id: "8a21cbff-2666-4339-aa21-ffe357962c57",
  device_id: "a".repeat(32),
  name: "Ravi's phone",
  paired: true,
  urls: ["http://192.168.1.7:8766"],
  last_sync_at: null,
  last_error: null,
  created_at: "2026-12-13T09:00:00Z",
};

const STATUS = {
  device_id: "b".repeat(32),
  device_name: "Family laptop",
  lan_enabled: true,
  listening: true,
  listen_error: null,
  port: 8766,
  urls: ["http://192.168.1.5:8766"],
  peers: [PEER],
};

type Call = { url: string; method: string; body: unknown };

function stub(responses: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      });
      const key = `${method} ${url.replace(/^.*\/api\/v1/, "")}`;
      const body = key in responses ? responses[key] : STATUS;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        text: async () => JSON.stringify(body),
        json: async () => body,
      };
    }),
  );
  return calls;
}

function renderSection() {
  return render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        fetcher: (url: string) =>
          fetch(`/api/v1${url}`).then(async (r) => JSON.parse(await r.text())),
      }}
    >
      <I18nProvider>
        <SyncSection />
      </I18nProvider>
    </SWRConfig>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("SyncSection", () => {
  it("lists paired devices and where this one is reachable", async () => {
    stub({});
    renderSection();
    expect(await screen.findByText("Ravi's phone")).toBeInTheDocument();
    expect(screen.getByText("Never synced")).toBeInTheDocument();
    expect(screen.getByText(/192\.168\.1\.5:8766/)).toBeInTheDocument();
    expect(screen.getByDisplayValue("Family laptop")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Save sync file/ });
    expect(link).toHaveAttribute("href", `/api/v1/sync/peers/${PEER.id}/file`);
  });

  it("syncs a device and reports what moved", async () => {
    const calls = stub({
      [`POST /sync/peers/${PEER.id}/sync`]: {
        sent: { rows: 2, tombstones: 1, blobs: 0 },
        received: { rows: 4, tombstones: 0, blobs: 1 },
        skipped: 0,
        at: "2026-12-13T10:00:00Z",
      },
    });
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: /Sync now/ }));
    expect(
      await screen.findByText(
        "Synced with Ravi's phone: received 4 changes and 1 files, sent 3 changes.",
      ),
    ).toBeInTheDocument();
    expect(
      calls.some((c) => c.method === "POST" && c.url.endsWith("/sync")),
    ).toBe(true);
  });

  it("shows a pairing code as QR and text, and pairs from a pasted code", async () => {
    const calls = stub({
      "POST /sync/pairing": { peer: PEER, code: "hmsync1:abc", urls: [] },
      "POST /sync/peers": { peer: { ...PEER, name: "Desk" }, reachable: false },
    });
    renderSection();
    fireEvent.click(
      await screen.findByRole("button", { name: /Show pairing code/ }),
    );
    expect(await screen.findByText("hmsync1:abc")).toBeInTheDocument();
    expect(document.querySelector("svg")).not.toBeNull();

    fireEvent.change(screen.getByLabelText(/Paste a pairing code/), {
      target: { value: " hmsync1:xyz " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(
      await screen.findByText(/Paired with Desk, but it couldn't be reached/),
    ).toBeInTheDocument();
    const pair = calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/sync/peers"),
    );
    expect(pair?.body).toEqual({ code: "hmsync1:xyz" });
  });

  it("fills message templates", () => {
    expect(fill("{name} sent {n}, {x}", { name: "A", n: 2 })).toBe(
      "A sent 2, {x}",
    );
  });
});
