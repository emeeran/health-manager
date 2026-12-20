import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TodaySummary } from "../../../lib/types/today";
import { TodayCard } from "../today-card";

function renderCard(body: TodaySummary) {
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
        <TodayCard />
      </MemoryRouter>
    </SWRConfig>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("TodayCard", () => {
  it("lists reminders and appointments with member links, not doses", async () => {
    renderCard({
      date: "2026-12-12",
      doses: [
        {
          member_id: "m2",
          member_name: "Ravi",
          medication_id: "med1",
          medicine: "Aspirin",
          dosage: "75 mg",
          slot: "noon",
          dose_count: 1,
          scheduled_time: "2026-12-12T13:00:00",
          annotation: null,
        },
      ],
      appointments: [
        {
          id: "a1",
          member_id: "m1",
          member_name: "Asha",
          title: "Cardiology",
          scheduled_at: "2026-12-13T09:00:00Z",
          location: "City Clinic",
        },
      ],
      reminders: [
        {
          id: "r1",
          member_id: "m1",
          member_name: "Asha",
          title: "Refill insulin",
          remind_at: "2026-12-10T09:00:00Z",
          overdue: true,
        },
      ],
    });

    expect(
      await screen.findByRole("heading", { name: "Today" }),
    ).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(2);
    const reminder = screen.getByRole("link", { name: /Refill insulin/ });
    expect(reminder).toHaveAttribute("href", "/members/m1");
    expect(within(reminder).getByText(/Overdue/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Cardiology/ })).toHaveAttribute(
      "href",
      "/members/m1",
    );
    // Doses moved to each member's page (TodaysMedicinesCard).
    expect(screen.queryByText(/Aspirin/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("No appointments or reminders today"),
    ).not.toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    renderCard({
      date: "2026-12-12",
      doses: [],
      appointments: [],
      reminders: [],
    });
    expect(
      await screen.findByText("No appointments or reminders today"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
