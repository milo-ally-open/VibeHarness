import { expect, test } from "bun:test";
import { currentConfirmation, finishConfirmation, requestConfirmation, subscribeConfirmations } from "./confirmation.js";

test("confirmations resolve in order and cancellation does not accept the next request", async () => {
  const seen: Array<string | null> = [];
  const unsubscribe = subscribeConfirmations(() => seen.push(currentConfirmation()?.message ?? null));
  const first = requestConfirmation({ message: "first" });
  const second = requestConfirmation({ message: "second", danger: true });
  expect(currentConfirmation()?.message).toBe("first");
  finishConfirmation(false);
  expect(await first).toBe(false);
  expect(currentConfirmation()?.message).toBe("second");
  finishConfirmation(true);
  expect(await second).toBe(true);
  expect(currentConfirmation()).toBeNull();
  unsubscribe();
  expect(seen).toEqual(["first", "first", "second", null]);
});
