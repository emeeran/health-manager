import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AboutSection } from "../about-section";

describe("AboutSection", () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("names the app, its version and where records are kept", () => {
    render(<AboutSection />);
    expect(
      screen.getByRole("heading", { name: "Family Health Manager" }),
    ).toBeInTheDocument();
    // vitest has no build-time version: the section falls back to "dev".
    expect(screen.getByText("Version").nextSibling).toHaveTextContent("dev");
    expect(screen.getByText("Web app")).toBeInTheDocument();
    expect(screen.getByText(/stored on the server/)).toBeInTheDocument();
  });

  it("says records stay on the computer in the desktop app", () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    render(<AboutSection />);
    expect(screen.getByText("Desktop app")).toBeInTheDocument();
    expect(screen.getByText(/stored on this computer/)).toBeInTheDocument();
  });
});
