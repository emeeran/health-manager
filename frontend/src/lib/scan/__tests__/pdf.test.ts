import { describe, expect, it } from "vitest";
import { buildImagePdf } from "../pdf";

const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

describe("buildImagePdf", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 0xff, 0xd9]);
  const pdf = decode(
    buildImagePdf([
      { jpeg, width: 1000, height: 1400 },
      { jpeg, width: 1400, height: 1000 },
    ]),
  );

  it("makes one A4-wide page per photo, keeping its aspect ratio", () => {
    expect(pdf.startsWith("%PDF-1.4")).toBe(true);
    expect(pdf).toContain("/Count 2");
    expect(pdf).toContain("/MediaBox [0 0 595 833]");
    expect(pdf).toContain("/MediaBox [0 0 595 425]");
    expect(pdf).toContain("/Filter /DCTDecode /Length 10");
  });

  it("writes an xref table whose offsets point at each object", () => {
    const xrefAt = Number(/startxref\n(\d+)/.exec(pdf)?.[1]);
    expect(pdf.slice(xrefAt, xrefAt + 4)).toBe("xref");
    const entries = pdf
      .slice(xrefAt)
      .split("\n")
      .filter((line) => / 00000 n $/.test(line))
      .map((line) => Number(line.slice(0, 10)));
    expect(entries).toHaveLength(8);
    entries.forEach((offset, i) =>
      expect(pdf.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true),
    );
  });

  it("refuses an empty scan", () => {
    expect(() => buildImagePdf([])).toThrow();
  });
});
