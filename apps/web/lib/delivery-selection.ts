import { z } from "zod";

const page = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).pipe(z.number().max(100_000));

export const deliverySelection = z.object({
  action: z.never().optional(), batchId: z.uuid(),
  flowPage: page.default(1),
});

export const focusDeliverySelection = deliverySelection.extend({ holdPage: page.optional() });
