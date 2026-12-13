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

const IDLE = { active: false, seconds_left: 0, session: null };

const STATUS = {
  device_id: "b".repeat(32),
  device_name: "Family laptop",
  lan_enabled: true,
  listening: true,
  listen_error: null,
  port: 8766,
  urls: ["http://192.168.1.5:8766"],
  peers: [PEER],
  auto_sync_seconds: 300,
  pairing: IDLE,
};

type Call = { url: string; method: string; body: unknown };

/** Responses keyed "METHOD /path". GET /sync/status answers with the last
 * status any call returned (like the server, which keeps pairing state). */
function stub(responses: Record<string, unknown>, status: unknown = STATUS) {
  const calls: Call[] = [];
  let current = status;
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
      const body = key in responses ? responses[key] : current;
      if (body && typeof body === "object" && "pairing" in body) current = body;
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
  it("lists paired devices with one Sync now and Add a device", async () => {
    stub({});
    renderSection();
    expect(await screen.findByText("Ravi's phone")).toBeInTheDocument();
    expect(screen.getByText("Not synced yet")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Sync now/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Add a device/ }),
    ).toBeInTheDocument();
    expect(screen.getByDisplayValue("Family laptop")).toBeInTheDocument();
  });

  it("syncs every paired device and reports the total", async () => {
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
        "Synced: received 4 changes and 1 files, sent 3 changes.",
      ),
    ).toBeInTheDocument();
    expect(
      calls.filter((c) => c.method === "POST" && c.url.endsWith("/sync")),
    ).toHaveLength(1);
  });

  it("adds a device: lists what it finds, picks one, compares numbers", async () => {
    const adding = { ...STATUS, peers: [], pairing: { ...IDLE, active: true } };
    const comparing = {
      ...adding,
      pairing: {
        active: true,
        seconds_left: 290,
        session: {
          direction: "outgoing",
          device_id: "c".repeat(32),
          name: "Desk",
          code: "482913",
        },
      },
    };
    const calls = stub(
      {
        "POST /sync/pairing-mode": adding,
        "GET /sync/discover": {
          devices: [
            {
              device_id: "c".repeat(32),
              name: "Desk",
              url: "http://192.168.1.9:8766",
              pairing: true,
              paired: false,
            },
          ],
        },
        "POST /sync/pair": comparing,
        "POST /sync/pair/confirm": {
          peer: { ...PEER, name: "Desk" },
          synced: null,
        },
      },
      { ...STATUS, peers: [] },
    );
    renderSection();
    fireEvent.click(
      await screen.findByRole("button", { name: /Add a device/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Desk/ }));
    expect(await screen.findByText("482 913")).toBeInTheDocument();
    expect(
      calls.find((c) => c.method === "POST" && c.url.endsWith("/sync/pair"))
        ?.body,
    ).toEqual({ address: "http://192.168.1.9:8766" });
    fireEvent.click(screen.getByRole("button", { name: /Numbers match/ }));
    expect(
      await screen.findByText(/Now tap Numbers match on Desk/),
    ).toBeInTheDocument();
  });

  it("pairs by typed address when discovery finds nothing", async () => {
    const adding = { ...STATUS, pairing: { ...IDLE, active: true } };
    const calls = stub({
      "POST /sync/pairing-mode": adding,
      "GET /sync/discover": { devices: [] },
      "POST /sync/pair": adding,
    });
    renderSection();
    fireEvent.click(
      await screen.findByRole("button", { name: /Add a device/ }),
    );
    const input = await screen.findByLabelText(/Not listed/);
    fireEvent.change(input, { target: { value: "192.168.1.20" } });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByText(/This device's address: 192.168.1.5:8766/);
    await vi.waitFor(() =>
      expect(
        calls.find((c) => c.method === "POST" && c.url.endsWith("/sync/pair"))
          ?.body,
      ).toEqual({ address: "192.168.1.20" }),
    );
  });

  it("fills message templates", () => {
    expect(fill("{name} sent {n}, {x}", { name: "A", n: 2 })).toBe(
      "A sent 2, {x}",
    );
  });
});
