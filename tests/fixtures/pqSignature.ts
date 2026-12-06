import type { SignedTransaction } from "algosdk";

// Structural test envelope only: not a cryptographically valid Falcon signature.
// Algod verifies signatures; these tests exercise ADv policy and SDK encoding.
export function pqSignature(): NonNullable<SignedTransaction["pqsig"]> {
  return { sch: new TextEncoder().encode("f1"), slt: 0,
    pk: new Uint8Array(1793).fill(1), sig: new Uint8Array(1280).fill(2) };
}
