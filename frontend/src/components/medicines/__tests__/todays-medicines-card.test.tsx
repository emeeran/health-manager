import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TodayDose, TodaySummary } from "../../../lib/types/today";
import { TodaysMedicinesCard } from "../todays-medicines-card";

function dose(overrides: Partial<TodayDose>): TodayDose {
  return {
    member_id: "m1",
    member_name: "Asha",
    medication_id: "med1",
    medicine: "Metformin",
    dosage: "500 mg",
    slot: "morning",
    dose_count: 1,
    scheduled_time: "2026-12-12T08:30:00",
    annotation: null,
    ...overrides,
  };
}

function renderCard(memberId: string, doses: TodayDose[]) {
  const body: TodaySummary = {
    date: "2026-12-12",
    doses,
    appointments: [],
    reminders: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    })),
  );
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <MemoryRouter>
        <TodaysMedicinesCard memberId={memberId} />
      </MemoryRouter>
    </SWRConfig>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TodaysMedicinesCard", () => {
  it("groups only this member's doses by slot, in time order", async () => {
    renderCard("m1", [
      dose({
        medication_id: "a",
        slot: "evening",
        scheduled_time: "2026-12-12T18:00:00",
      }),
      dose({ medication_id: "b", medicine: "Atorvastatin", dosage: "10 mg" }),
      dose({ medication_id: "c" }),
      dose({ member_id: "m2", medication_id: "d", medicine: "Aspirin" }),
    ]);

    const card = await screen.findByRole("region", {
      name: /Today's medicines/,
    });
    const rows = within(card).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent(/morning.*08:30/i);
    expect(rows[0]).toHaveTextContent("Atorvastatin 10 mg");
    expect(rows[0]).toHaveTextContent("Metformin 500 mg");
    expect(rows[1]).toHaveTextContent(/evening.*18:00/i);
    expect(card).not.toHaveTextContent("Aspirin");
    expect(within(card).getByRole("link", { name: /Manage/ })).toHaveAttribute(
      "href",
      "/medicines?member=m1",
    );
  });

  it("renders nothing when the member has no doses today", async () => {
    const { container } = renderCard("m1", [dose({ member_id: "m2" })]);
    // Let SWR resolve, then confirm the card stayed empty.
    await new Promise((r) => setTimeout(r, 50));
    expect(container).toBeEmptyDOMElement();
  });
});
