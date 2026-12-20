import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScanAiSection, isLocalUrl } from "../scan-ai-section";

const OFF = {
  enabled: false,
  provider: "ollama",
  base_url: "http://localhost:11434/v1",
  model: "",
  has_api_key: false,
};

function mockFetch(
  role: string,
  extra?: (url: string, init?: RequestInit) => unknown,
) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let body: unknown = extra?.(url, init);
    if (body === undefined) {
      if (url.endsWith("/household"))
        body = { id: "h", name: "H", my_role: role };
      else if (url.endsWith("/scan-ai/settings")) body = OFF;
      else body = {};
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  });
}

function renderSection() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ScanAiSection />
    </SWRConfig>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("ScanAiSection", () => {
  it("tells apart local and cloud URLs", () => {
    expect(isLocalUrl("http://localhost:11434/v1")).toBe(true);
    expect(isLocalUrl("http://192.168.1.20:11434/v1")).toBe(true);
    expect(isLocalUrl("http://[::1]:11434")).toBe(true);
    expect(isLocalUrl("https://api.anthropic.com")).toBe(false);
    expect(isLocalUrl("http://172.40.0.1")).toBe(false);
  });

  it("is read-only for non-admins", async () => {
    vi.stubGlobal("fetch", mockFetch("member"));
    renderSection();
    expect(
      await screen.findByText(/only household admins/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Save" }),
    ).not.toBeInTheDocument();
  });

  it("loads models from Ollama and saves", async () => {
    const fetchMock = mockFetch("admin", (url, init) => {
      if (url.endsWith("/scan-ai/models"))
        return { models: ["llama3.2", "qwen2.5"] };
      if (url.endsWith("/scan-ai/settings") && init?.method === "PUT")
        return { ...OFF, ...JSON.parse(String(init.body)), has_api_key: false };
      return undefined;
    });
    vi.stubGlobal("fetch", fetchMock);
    renderSection();

    await userEvent.click(await screen.findByLabelText(/use ai/i));
    // Local by default: no cloud warning, no key field.
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("API key")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /load models/i }));
    expect(await screen.findByText(/2 models available/)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveValue(
      "llama3.2",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([, init]) => init?.method === "PUT",
      );
      expect(JSON.parse(String(put?.[1]?.body))).toEqual({
        enabled: true,
        provider: "ollama",
        base_url: "http://localhost:11434/v1",
        model: "llama3.2",
      });
    });
  });

  it("switching to a cloud provider warns and asks for a key", async () => {
    vi.stubGlobal("fetch", mockFetch("admin"));
    renderSection();
    await userEvent.selectOptions(
      await screen.findByLabelText("Provider"),
      "anthropic",
    );
    expect(screen.getByLabelText("Server URL")).toHaveValue(
      "https://api.anthropic.com",
    );
    expect(screen.getByLabelText("API key")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Model" })).toHaveValue(
      "claude-opus-5-5",
    );
    expect(screen.getByRole("note")).toHaveTextContent(/cloud service/);
  });
});
