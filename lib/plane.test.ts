import { describe, expect, it } from "vitest";
import { parseSlonkRef, PlaneClient } from "./plane";

describe("parseSlonkRef", () => {
  it("parses the branch convention", () => {
    expect(parseSlonkRef("feature/BACKEND-128-login-rate-limit")).toEqual({
      identifier: "BACKEND",
      sequence: 128,
    });
    expect(parseSlonkRef("fix/WEB-7-null-guard")).toEqual({
      identifier: "WEB",
      sequence: 7,
    });
    expect(parseSlonkRef("chore/OPS-42")).toEqual({
      identifier: "OPS",
      sequence: 42,
    });
  });

  it("ignores unrelated branches", () => {
    expect(parseSlonkRef("main")).toBeNull();
    expect(parseSlonkRef("feature/no-key-here")).toBeNull();
    expect(parseSlonkRef(null)).toBeNull();
  });

  it("rejects identifiers that cannot be a Plane issue number", () => {
    expect(parseSlonkRef("feature/OPS-0-zero")).toBeNull();
    expect(parseSlonkRef("feature/OPS-9007199254740993-overflow")).toBeNull();
  });
});

function planeHarness(pages: Record<string, unknown>, fetchOptions?: RequestInit[]) {
  const calls: URL[] = [];
  const fetchImpl = (async (input: URL | RequestInfo, options?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    if (options !== undefined) fetchOptions?.push(options);
    const body = pages[url.pathname];
    if (body === undefined) return new Response(null, { status: 404 });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const planeSettings = {
  baseUrl: "https://plane.example.com/api/v1",
  token: "test-plane-secret",
  workspace: "agents",
  webUrl: "https://app.example.com",
};
const workspace = "/api/v1/workspaces/agents";
const issue = `${workspace}/work-items/BACKEND-128/`;
const states = `${workspace}/projects/p2/states/`;

describe("PlaneClient.flowFor", () => {
  it("reads the issue by key and orders the states without paging work items", async () => {
    const options: RequestInit[] = [];
    const { fetchImpl, calls } = planeHarness({
      [issue]: { id: "i1", state: "s3", project: "p2" },
      [states]: {
        results: [
          { id: "s1", name: "Backlog", sequence: 2 },
          { id: "s3", name: "Development", sequence: 4 },
          { id: "s2", name: "Analysis", sequence: 3 },
        ],
      },
    }, options);
    const client = new PlaneClient(planeSettings, fetchImpl);
    const flow = await client.flowFor("BACKEND", 128);
    expect(flow).toEqual({
      issueKey: "BACKEND-128",
      issueUrl:
        "https://app.example.com/agents/browse/BACKEND-128",
      states: ["Backlog", "Analysis", "Development"],
      currentIndex: 2,
    });
    expect(calls.map((url) => url.pathname)).toEqual([issue, states]);
    expect(calls[0]?.searchParams.get("fields")).toBe("id,project,state");
    expect(options[0]).toMatchObject({
      redirect: "error",
      headers: { "X-Api-Key": planeSettings.token },
    });
    expect(JSON.stringify(flow)).not.toContain(planeSettings.token);
  });

  it("does not ask for states if the issue was not found", async () => {
    const { fetchImpl, calls } = planeHarness({});
    const client = new PlaneClient(planeSettings, fetchImpl);
    expect(await client.flowFor("NOPE", 1)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("shares the project states across simultaneous issues", async () => {
    const { fetchImpl, calls } = planeHarness({
      [issue]: { id: "i1", state: "s1", project: "p2" },
      [`${workspace}/work-items/BACKEND-129/`]: { id: "i2", state: "s1", project: "p2" },
      [states]: { results: [{ id: "s1", name: "Backlog", sequence: 1 }] },
    });
    const client = new PlaneClient(planeSettings, fetchImpl);
    const flows = await Promise.all([client.flowFor("BACKEND", 128), client.flowFor("BACKEND", 129)]);
    expect(flows.map((flow) => flow?.currentIndex)).toEqual([0, 0]);
    expect(calls.filter((url) => url.pathname === states)).toHaveLength(1);
  });

  it("rejects oversized UTF-8 data with no content length", async () => {
    const { fetchImpl } = planeHarness({ [issue]: "🧪".repeat(550_000) });
    const client = new PlaneClient(planeSettings, fetchImpl);
    await expect(client.flowFor("BACKEND", 128)).rejects.toThrow("response is too large");
  });

  it("rejects response IDs that could change the URL path", async () => {
    const { fetchImpl, calls } = planeHarness({
      [issue]: { id: "i1", state: "s1", project: ".." },
    });
    const client = new PlaneClient(planeSettings, fetchImpl);
    await expect(client.flowFor("BACKEND", 128)).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});
