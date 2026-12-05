import { z } from "zod";
import type { SlonkFlow } from "../contract";

export interface PlaneSettings {
  baseUrl: string;
  token: string;
  workspace: string;
  webUrl: string | null;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const planeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const issueSchema = z.object({ id: planeId, project: planeId, state: planeId.nullable() });
const stateSchema = z.object({ id: planeId, name: z.string().min(1), sequence: z.number() });
const stateList = z.array(stateSchema).max(100);
const statesSchema = z.union([
  stateList,
  z.object({ results: stateList }).transform(({ results }) => results),
]);
type PlaneState = z.infer<typeof stateSchema>;

/** Read-only Plane API v1 client. Project states are shared within a refresh. */
export class PlaneClient {
  private readonly states = new Map<string, Promise<PlaneState[]>>();

  constructor(
    private readonly settings: PlaneSettings,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly signal?: AbortSignal,
  ) {}

  private async request(path: string, query: Record<string, string>): Promise<unknown> {
    const url = new URL(`${this.settings.baseUrl.replace(/\/+$/, "")}/${path}`);
    url.search = new URLSearchParams(query).toString();
    const timeout = AbortSignal.timeout(8000);
    const response = await this.fetchImpl(url, {
      headers: { Accept: "application/json", "X-Api-Key": this.settings.token },
      signal: this.signal === undefined ? timeout : AbortSignal.any([this.signal, timeout]),
      redirect: "error",
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    try {
      if (!response.ok) throw new Error(`Plane API returned HTTP ${response.status}`);
      const type = response.headers.get("content-type")?.split(";")[0]?.trim();
      if (type !== "application/json" || response.body === null) {
        throw new Error("Plane API returned an invalid response type");
      }
      if (Number(response.headers.get("content-length")) > MAX_BODY_BYTES) {
        throw new Error("Plane API response is too large");
      }

      const decoder = new TextDecoder();
      let bytes = 0;
      let text = "";
      const reader = response.body.getReader();
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BODY_BYTES) {
            await reader.cancel();
            throw new Error("Plane API response is too large");
          }
          text += decoder.decode(value, { stream: true });
        }
      } finally {
        reader.releaseLock();
      }
      return JSON.parse(text + decoder.decode()) as unknown;
    } finally {
      if (response.body !== null && !response.bodyUsed) await response.body.cancel();
    }
  }

  private listStates(projectId: string): Promise<PlaneState[]> {
    const cached = this.states.get(projectId);
    if (cached !== undefined) return cached;
    const pending = this.request(`workspaces/${this.workspace}/projects/${projectId}/states/`, {
      fields: "id,name,sequence",
      per_page: "100",
    }).then((response) => {
      if (response === null) return [];
      return statesSchema.parse(response).sort((a, b) => a.sequence - b.sequence);
    });
    this.states.set(projectId, pending);
    return pending;
  }

  private get workspace(): string {
    return encodeURIComponent(this.settings.workspace);
  }

  async flowFor(projectIdentifier: string, sequence: number): Promise<SlonkFlow | null> {
    const issueKey = `${projectIdentifier}-${sequence}`;
    const response = await this.request(
      `workspaces/${this.workspace}/work-items/${encodeURIComponent(issueKey)}/`,
      { fields: "id,project,state" },
    );
    if (response === null) return null;
    const issue = issueSchema.parse(response);
    const states = await this.listStates(issue.project);
    if (states.length === 0) return null;
    const web = this.settings.webUrl ?? this.settings.baseUrl.replace(/\/api\/v1\/?$/, "");
    return {
      issueKey,
      issueUrl: `${web.replace(/\/+$/, "")}/${this.workspace}/browse/${encodeURIComponent(issueKey)}`,
      states: states.map((state) => state.name.slice(0, 80)),
      currentIndex: states.findIndex((state) => state.id === issue.state),
    };
  }
}

/** `feature/BACKEND-128-login-rate-limit` → { identifier: "BACKEND", sequence: 128 }. */
export function parseSlonkRef(
  branch: string | null,
): { identifier: string; sequence: number } | null {
  if (branch === null) return null;
  const match = /(?:^|\/)(?:feature|fix|chore)\/([A-Z][A-Z0-9]*)-(\d+)(?:-|$)/.exec(branch);
  if (match === null) return null;
  const sequence = Number(match[2]);
  return Number.isSafeInteger(sequence) && sequence > 0
    ? { identifier: match[1] as string, sequence }
    : null;
}
