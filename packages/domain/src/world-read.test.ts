import { Prisma } from "@prisma/client";
import { expect, it, vi } from "vitest";
import { AppError } from "./errors";
import { retryWorldRead } from "./world-read";

const sqlError = (code: string) => new Prisma.PrismaClientKnownRequestError("Read failed", {
  code: "P2010", clientVersion: "test", meta: { code },
});

it.each(["40001", "40P01"])("bounds a raw lock conflict (%s) to one fresh attempt", async code => {
  const last = sqlError(code);
  const read = vi.fn().mockRejectedValueOnce(sqlError(code)).mockRejectedValue(last);
  await expect(retryWorldRead(read)).rejects.toBe(last);
  expect(read).toHaveBeenCalledTimes(2);
});

it("leaves deliberate access and source errors and unrelated SQL failures alone", async () => {
  for (const error of [new AppError(403, "FORBIDDEN", "Denied"), new AppError(409, "SOURCE_CHANGED", "Refresh"),
    sqlError("57014"), new Error("40001")]) {
    const read = vi.fn().mockRejectedValue(error);
    await expect(retryWorldRead(read)).rejects.toBe(error);
    expect(read).toHaveBeenCalledTimes(1);
  }
});
