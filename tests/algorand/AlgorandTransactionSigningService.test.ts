import { pqSignature } from "../fixtures/pqSignature";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import algosdk from "algosdk";
import type { NotarizationProof } from "../../src/types";
import { AlgorandService } from "../../src/services/algorand/AlgorandService";
import { AlgorandTransactionSigningService } from "../../src/services/algorand/AlgorandTransactionSigningService";
import { WalletService } from "../../src/services/wallet/WalletService";

const TEST_ACCOUNT = algosdk.generateAccount();

const PROOF: NotarizationProof = {
  payload: {
    appId: "algorand-document-vault",
    schemaVersion: "1.0",
    hash: {
      algorithm: "SHA-256",
      value:
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    },
  },
  status: "pending_wallet_signature",
  createdAt: "2026-07-12T00:00:00.000Z",
};

function mockApprovedSuggestedParams() {
  vi.spyOn(
    AlgorandService,
    "createAlgodClient"
  ).mockReturnValue({
    getTransactionParams: () => ({
      do: async () => ({
        fee: 1000n,
        minFee: 1000n,
        firstValid: 1n,
        lastValid: 1001n,
        genesisID: "testnet-v1.0",
        genesisHash: new Uint8Array(32),
        flatFee: true,
      }),
    }),
  } as never);
}

describe("AlgorandTransactionSigningService", () => {
  it("accepts Pera's Falcon fee adjustment and returns the actual signed transaction ID", async () => {
    mockApprovedSuggestedParams();
    let originalId = "";
    let signedId = "";
    vi.spyOn(WalletService, "signSingleTransaction").mockImplementation(async (transaction) => {
      originalId = transaction.txID();
      const adjusted = algosdk.Transaction.fromEncodingData(transaction.toEncodingData());
      adjusted.fee = 3000n;
      signedId = adjusted.txID();
      return algosdk.encodeMsgpack(new algosdk.SignedTransaction({ txn: adjusted, pqsig: pqSignature(), sgnr: algosdk.generateAccount().addr }));
    });
    const result = await AlgorandTransactionSigningService.signProofTransaction(PROOF, TEST_ACCOUNT.addr.toString());
    expect(result.txId).toBe(signedId);
    expect(result.txId).not.toBe(originalId);
    expect(algosdk.decodeSignedTransaction(result.signedTransaction).txn.txID()).toBe(result.txId);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns wallet bytes only after decoding and validating the signed transaction", async () => {
    mockApprovedSuggestedParams();
    vi.spyOn(
      WalletService,
      "signSingleTransaction"
    ).mockImplementation(async (transaction) =>
      transaction.signTxn(TEST_ACCOUNT.sk)
    );

    const result =
      await AlgorandTransactionSigningService.signProofTransaction(
        PROOF,
        TEST_ACCOUNT.addr.toString()
      );

    expect(result.txId).toHaveLength(52);
    expect(result.signedTransactionByteLength).toBeGreaterThan(0);
  });

  it("rejects malformed wallet bytes before they can reach submission", async () => {
    mockApprovedSuggestedParams();
    vi.spyOn(
      WalletService,
      "signSingleTransaction"
    ).mockResolvedValue(new Uint8Array([1, 2, 3]));

    await expect(
      AlgorandTransactionSigningService.signProofTransaction(
        PROOF,
        TEST_ACCOUNT.addr.toString()
      )
    ).rejects.toThrow("malformed signed transaction");
  });

  it("does not call the wallet signer when transaction policy rejects the constructed transaction", async () => {
    vi.spyOn(
      AlgorandService,
      "createAlgodClient"
    ).mockReturnValue({
      getTransactionParams: () => ({
        do: async () => ({
          fee: 2000n,
          minFee: 1000n,
          firstValid: 1n,
          lastValid: 1001n,
          genesisID: "testnet-v1.0",
          genesisHash: new Uint8Array(32),
          flatFee: true,
        }),
      }),
    } as never);

    const signerSpy = vi
      .spyOn(WalletService, "signSingleTransaction")
      .mockResolvedValue(new Uint8Array([1, 2, 3]));

    await expect(
      AlgorandTransactionSigningService.signProofTransaction(
        PROOF,
        TEST_ACCOUNT.addr.toString()
      )
    ).rejects.toThrow(
      "Algorand transaction rejected by ADv policy: Transaction fee does not match the approved ADv proof transaction fee."
    );

    expect(signerSpy).not.toHaveBeenCalled();
  });

  it("times out an unresponsive wallet without submitting a transaction", async () => {
    vi.useFakeTimers();
    vi.spyOn(
      AlgorandService,
      "createAlgodClient"
    ).mockReturnValue({
      getTransactionParams: () => ({
        do: async () => ({
          fee: 1000n,
          minFee: 1000n,
          firstValid: 1n,
          lastValid: 1001n,
          genesisID: "testnet-v1.0",
          genesisHash: new Uint8Array(32),
          flatFee: true,
        }),
      }),
    } as never);

    const signerSpy = vi
      .spyOn(WalletService, "signSingleTransaction")
      .mockReturnValue(new Promise(() => undefined));

    const signing =
      AlgorandTransactionSigningService.signProofTransaction(
        PROOF,
        TEST_ACCOUNT.addr.toString(),
        { timeoutMs: 25 }
      );
    const timeoutExpectation = expect(signing).rejects.toThrow(
      "Wallet approval timed out before a signature was received."
    );

    await vi.advanceTimersByTimeAsync(25);

    await timeoutExpectation;
    expect(signerSpy).toHaveBeenCalledOnce();
  });

  it("cancels an unresponsive wallet wait without a signed result", async () => {
    vi.spyOn(
      AlgorandService,
      "createAlgodClient"
    ).mockReturnValue({
      getTransactionParams: () => ({
        do: async () => ({
          fee: 1000n,
          minFee: 1000n,
          firstValid: 1n,
          lastValid: 1001n,
          genesisID: "testnet-v1.0",
          genesisHash: new Uint8Array(32),
          flatFee: true,
        }),
      }),
    } as never);

    const signerSpy = vi
      .spyOn(WalletService, "signSingleTransaction")
      .mockReturnValue(new Promise(() => undefined));
    const controller = new AbortController();
    const signing =
      AlgorandTransactionSigningService.signProofTransaction(
        PROOF,
        TEST_ACCOUNT.addr.toString(),
        { signal: controller.signal }
      );
    const cancellationExpectation = expect(signing).rejects.toThrow(
      "Wallet approval wait was cancelled by the application."
    );

    await vi.waitFor(() => expect(signerSpy).toHaveBeenCalledOnce());
    controller.abort();

    await cancellationExpectation;
  });
});
