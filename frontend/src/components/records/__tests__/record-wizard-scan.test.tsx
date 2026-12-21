import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import RecordWizard from "../record-wizard";

vi.mock("../../../lib/api/records", () => ({ createRecord: vi.fn() }));
vi.mock("../../../lib/api/attachments", () => ({
  uploadAttachments: vi.fn(),
}));
vi.mock("../../../lib/api/medications", () => ({
  listMedications: vi.fn(async () => []),
}));
vi.mock("../../../lib/api/providers", () => ({
  listProviders: vi.fn(async () => []),
}));
vi.mock("../../../lib/api/scan-ai", () => ({
  getScanAiSettings: vi.fn(async () => ({ enabled: false })),
}));
vi.mock("../../../lib/scan/extract", () => ({
  extractRecord: vi.fn(async () => {
    throw new Error("Unreadable");
  }),
}));
vi.mock("../../../lib/scan/pdf", () => ({
  photosToPdf: vi.fn(
    async (photos: File[], name: string) =>
      new File([`${photos.length} pages`], name, { type: "application/pdf" }),
  ),
}));

import { createRecord } from "../../../lib/api/records";
import { uploadAttachments } from "../../../lib/api/attachments";
import { photosToPdf } from "../../../lib/scan/pdf";

const photo = (name: string) => new File(["x"], name, { type: "image/jpeg" });

beforeEach(() => {
  vi.mocked(createRecord).mockReset();
  vi.mocked(uploadAttachments).mockReset();
  vi.mocked(photosToPdf).mockClear();
});

describe("RecordWizard scan and upload", () => {
  it("attaches camera pages as one PDF and uploads as they are", async () => {
    vi.mocked(createRecord).mockResolvedValue({ id: "r1" } as never);
    vi.mocked(uploadAttachments).mockResolvedValue([] as never);
    const onCreated = vi.fn();
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <RecordWizard memberId="m1" onCreated={onCreated} />
      </SWRConfig>,
    );

    expect(screen.getByRole("button", { name: "Scan" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();

    const camera = container.querySelector<HTMLInputElement>("input[capture]")!;
    fireEvent.change(camera, { target: { files: [photo("p1.jpg")] } });
    fireEvent.change(camera, { target: { files: [photo("p2.jpg")] } });
    const upload = screen.getByLabelText("Scan or upload document");
    const report = new File(["%PDF"], "report.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(upload, { target: { files: [report] } });

    expect(await screen.findByText(/Scan · 2 pages/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Scan next page" }),
    ).toBeInTheDocument();
    // The failed read leaves the documents attached, form unfilled.
    await screen.findByRole("alert");

    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), {
      target: { value: "lab_test" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create record" }));

    await waitFor(() =>
      expect(onCreated).toHaveBeenCalledWith({ id: "r1" }, 2),
    );
    const [pages] = vi.mocked(photosToPdf).mock.calls[0];
    expect(pages.map((f) => (f as File).name)).toEqual(["p1.jpg", "p2.jpg"]);
    const attached = vi.mocked(uploadAttachments).mock.calls[0][2];
    expect(attached.map((f) => f.name)).toEqual([
      expect.stringMatching(/^Scan \d{4}-\d{2}-\d{2}\.pdf$/),
      "report.pdf",
    ]);
  });
});
