import { useEffect, useState } from "react";
import { experimental_useRpcQuery, useSdk } from "@get-bb/plugin-sdk/app";
import { dashboardRpcContract } from "../contract";
import { GitHubActionsPanel } from "../components/github-actions-panel";
import { MachineCard } from "../components/machine-card";
import { ThreadCard } from "../components/thread-card";

export function DashboardPanel() {
  const sdk = useSdk();
  const [primaryHostId, setPrimaryHostId] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void sdk.system.config({ signal: controller.signal }).then(
      ({ primaryHostId }) => {
        if (!controller.signal.aborted) setPrimaryHostId(primaryHostId);
      },
      () => {},
    );
    return () => controller.abort();
  }, [sdk]);

  const query = experimental_useRpcQuery({
    contract: dashboardRpcContract,
    method: "snapshot",
    input: {},
  });
  const snapshot = query.data?.generatedAt ? query.data : null;
  const failed = query.error !== null && query.error !== undefined;

  return (
    <div className="h-full overflow-y-auto p-4 md:p-5">
      <div className="@container mx-auto flex w-full max-w-6xl flex-col gap-4">
        {snapshot === null ? (
          <p className="text-sm text-muted-foreground">
            {failed
              ? "Dashboard could not read the fleet snapshot."
              : "Collecting fleet snapshot…"}
          </p>
        ) : (
          <div className="flex flex-wrap gap-3">
            {snapshot.machines.map((machine) => (
              <MachineCard key={machine.hostId} machine={machine} />
            ))}
            {snapshot.machines.length === 0 ? (
              <div className="text-sm text-muted-foreground">No enrolled machines.</div>
            ) : null}
          </div>
        )}
        <GitHubActionsPanel />
        {snapshot === null ? null : (
          <>
            <hr className="border-border" />
            {snapshot.slonkEnabled ? null : (
              <p className="text-xs text-muted-foreground">
                Slonk flow requires a Plane API URL, workspace and API key in Dashboard settings.
              </p>
            )}
            <div className="grid grid-cols-1 gap-3 @min-[29rem]:grid-cols-2 @min-[42rem]:grid-cols-3">
              {snapshot.threads.map((thread) => (
                <ThreadCard key={thread.threadId} thread={thread} primaryHostId={primaryHostId} />
              ))}
              {snapshot.threads.length === 0 ? (
                <div className="text-sm text-muted-foreground">No open threads.</div>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
