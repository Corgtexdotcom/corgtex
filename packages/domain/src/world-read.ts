import { Prisma } from "@prisma/client";

// A role transfer can invalidate a repeatable-read snapshot while a raw
// permission query waits for a shared lock. Start the entire read once more,
// including its access checks. Never replay a command or reuse prior proofs.
export async function retryWorldRead<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2010"
      && (error.meta?.code === "40001" || error.meta?.code === "40P01")) return read();
    throw error;
  }
}
