import { afterEach, describe, expect, it, vi } from "vitest";
import { printPage, shareFileNatively } from "../desktop";

type Win = Window & { HmAndroid?: unknown };

afterEach(() => {
  delete (window as Win).HmAndroid;
  vi.restoreAllMocks();
});

describe("Android bridge helpers", () => {
  it("prints through the browser without the bridge", () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    printPage();
    expect(print).toHaveBeenCalledOnce();
  });

  it("prints through the Android shell when it is there", () => {
    const bridge = { print: vi.fn(), shareFile: vi.fn() };
    (window as Win).HmAndroid = bridge;
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    document.title = "Medicine schedule";
    printPage();
    expect(bridge.print).toHaveBeenCalledWith("Medicine schedule");
    expect(print).not.toHaveBeenCalled();
  });

  it("shares files as base64 only on Android", async () => {
    const blob = new Blob(["a,b\r\n1,2"], { type: "text/csv" });
    expect(await shareFileNatively("meds.csv", blob)).toBe(false);

    const bridge = { print: vi.fn(), shareFile: vi.fn() };
    (window as Win).HmAndroid = bridge;
    expect(await shareFileNatively("meds.csv", blob)).toBe(true);
    expect(bridge.shareFile).toHaveBeenCalledWith(
      "meds.csv",
      "text/csv",
      btoa("a,b\r\n1,2"),
    );
  });
});
