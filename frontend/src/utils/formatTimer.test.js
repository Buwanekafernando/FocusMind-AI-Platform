import { expect, it } from "vitest";
import { formatTimer } from "./formatTimer";

it("rounds remaining seconds up and elapsed stopwatch seconds down", () => {
  expect(formatTimer(1499999, { countdown: true })).toBe("25:00");
  expect(formatTimer(1, { countdown: true })).toBe("00:01");
  expect(formatTimer(0, { countdown: true })).toBe("00:00");
  expect(formatTimer(1999)).toBe("00:01");
});
