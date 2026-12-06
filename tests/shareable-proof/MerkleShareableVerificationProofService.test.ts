import algosdk from "algosdk";
import { pqSignature } from "../fixtures/pqSignature";
import { AlgorandService } from "../../src/services/algorand/AlgorandService";
import { AlgorandProofNoteService } from "../../src/services/algorand/AlgorandProofNoteService";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MerkleTreeService } from "../../src/services/merkle";
import { BatchEvidenceRecordService } from "../../src/services/notarization/BatchEvidenceRecordService";
import { NotarizationService } from "../../src/services/notarization/NotarizationService";
import { MerkleShareableVerificationProofService } from "../../src/services/shareable-proof/MerkleShareableVerificationProofService";
import { VerificationLinkService } from "../../src/services/verification-link/VerificationLinkService";

const hashes = [
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
];

async function createConfirmedEvidence() {
  const tree = await MerkleTreeService.build(hashes);
  const proof = NotarizationService.createMerkleBatchProof(tree.root, tree.leafCount);
  const evidence = BatchEvidenceRecordService.createDraft(
    tree,
    hashes.map((hashValue, sourceIndex) => ({
      sourceIndex,
      documentName: `${sourceIndex}.txt`,
      size: 1,
      lastModified: 0,
      hashAlgorithm: "SHA-256" as const,
      hashValue,
    })),
    proof
  );
  return {
    batch: {
      ...evidence.batch,
      status: "confirmed" as const,
      algorandTransactionId: "A".repeat(52),
      confirmedRound: 123,
      confirmedAt: "2026-09-12T00:00:00.000Z",
    },
    member: evidence.members[0],
  };
}

describe("MerkleShareableVerificationProofService", () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([false, true])("verifies unchanged Merkle proof format with PQ=%s", async (pq) => {
    const { batch, member } = await createConfirmedEvidence();
    const account = algosdk.generateAccount();
    const txn = algosdk.makePaymentTxnWithSuggestedParamsFromObject({
      sender: account.addr, receiver: account.addr, amount: 0,
      note: AlgorandProofNoteService.createNote(batch.proof),
      suggestedParams: { fee: pq ? 3000n : 1000n, minFee: 1000n, flatFee: true,
        firstValid: 1n, lastValid: 1001n, genesisID: "testnet-v1.0", genesisHash: new Uint8Array(32) },
    });
    batch.algorandTransactionId = txn.txID();
    const proof = await MerkleShareableVerificationProofService.create(batch, member);
    const before = JSON.stringify(proof);
    vi.spyOn(AlgorandService, "createAlgodClient").mockReturnValue({ pendingTransactionInformation: () => ({
      do: async () => ({ confirmedRound: 123n, txn: { txn, pqsig: pq ? pqSignature() : undefined } }),
    }) } as never);
    expect((await MerkleShareableVerificationProofService.verify(hashes[0], proof)).verified).toBe(true);
    expect(JSON.stringify(proof)).toBe(before);
    expect((await MerkleShareableVerificationProofService.verify("f".repeat(64), proof)).status).toBe("document_mismatch");
  });

  it("creates and validates a document-specific membership proof", async () => {
    const { batch, member } = await createConfirmedEvidence();
    const proof = await MerkleShareableVerificationProofService.create(batch, member);

    await expect(MerkleShareableVerificationProofService.validate(proof)).resolves.toMatchObject({
      valid: true,
      errors: [],
    });
  });

  it("round trips a v2 verification link without accepting a changed sibling", async () => {
    const { batch, member } = await createConfirmedEvidence();
    const url = await VerificationLinkService.createMerkleUrl(
      batch,
      member,
      "https://example.test/"
    );
    const parsed = await VerificationLinkService.parseHash(new URL(url).hash);

    expect(parsed.valid).toBe(true);
    expect(parsed.envelope?.version).toBe("adv-verification-link-v2");

    const proof = await MerkleShareableVerificationProofService.create(batch, member);
    proof.evidence.siblings[0].hash = "c".repeat(64);
    await expect(MerkleShareableVerificationProofService.validate(proof)).resolves.toMatchObject({
      valid: false,
    });
  });
});
