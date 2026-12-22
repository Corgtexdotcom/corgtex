import { z } from "zod";

export const deliverySelection = z.object({
  action: z.never().optional(), batchId: z.uuid(),
  flowPage: z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).pipe(z.number().max(100_000)).default(1),
});
