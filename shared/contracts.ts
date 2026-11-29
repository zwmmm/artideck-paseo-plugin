import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const sessionDataRpc = defineRpc({
  name: "artideck.session-data",
  input: z.object({ agentId: z.string(), workspaceId: z.string() }),
  output: z.object({
    localProbe: z.string().optional(),
    artifacts: z.array(z.object({ artifact: z.string(), url: z.string() })),
  }),
});

export const workspaceChanges = defineSubscription({
  name: "artideck.workspace-changes",
  input: z.object({ workspaceId: z.string() }),
  event: z.object({ changed: z.literal(true) }),
});
