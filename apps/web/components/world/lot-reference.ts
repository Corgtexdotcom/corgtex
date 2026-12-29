// A visual cross-check for packing slips. Links and commands always use the full batch ID.
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function lotReference(batchId: string) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(batchId)) return undefined;
  // Fold the UUID into twelve base32 digits, so both ends distinguish similar IDs.
  const value = BigInt("0x" + batchId.replaceAll("-", ""));
  const folded = value ^ (value >> 60n) ^ (value >> 120n);
  let code = "";
  for (let shift = 55n; shift >= 0n; shift -= 5n) {
    code += alphabet[Number((folded >> shift) & 31n)];
  }
  return [code.slice(0, 4), code.slice(4, 8), code.slice(8)].join("-");
}
