import {
  createServiceToken,
  definePlugin,
  type ServiceToken,
} from "@vibeharness/sdk";

export interface SteeringQueue {
  begin(sessionId: string): void;
  enqueue(sessionId: string, message: string): "accepted" | "inactive" | "full";
  takeNext(sessionId: string): string | undefined;
  finish(sessionId: string): void;
}

export const SteeringQueueToken: ServiceToken<SteeringQueue> = createServiceToken(
  "vibeharness.agent.steering-queue",
);

const maxQueuedMessages = 20;

export const steeringQueue = definePlugin({
  name: "@vibeharness/agent.steering-queue",
  version: "0.1.0",
  provides: [SteeringQueueToken],
}, (context) => {
  const queues = new Map<string, string[]>();
  const service: SteeringQueue = {
    begin(sessionId) {
      queues.set(sessionId, []);
    },
    enqueue(sessionId, message) {
      const queue = queues.get(sessionId);
      if (!queue) return "inactive";
      if (queue.length >= maxQueuedMessages) return "full";
      queue.push(message);
      return "accepted";
    },
    takeNext(sessionId) {
      const queue = queues.get(sessionId);
      if (!queue) return undefined;
      const message = queue.shift();
      if (message === undefined) queues.delete(sessionId);
      return message;
    },
    finish(sessionId) {
      queues.delete(sessionId);
    },
  };

  context.provide(SteeringQueueToken, service);
  return () => queues.clear();
});
