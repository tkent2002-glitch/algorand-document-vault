import { pqSignature } from "../fixtures/pqSignature";
import { describe, expect, it } from "vitest";
import algosdk from "algosdk";
import { AlgorandProofTransactionValidationService } from "../../src/services/algorand/AlgorandProofTransactionValidationService";

const TEST_ACCOUNT = algosdk.generateAccount();
const OTHER_ACCOUNT = algosdk.generateAccount();
const EXPECTED_NOTE = new TextEncoder().encode("adv-test-proof");

function createTransaction(receiver = TEST_ACCOUNT.addr) {
  return algosdk.makePaymentTxnWithSuggestedParamsFromObject({
    sender: TEST_ACCOUNT.addr,
    receiver,
    amount: 0,
    note: EXPECTED_NOTE,
    suggestedParams: {
      fee: 1000n,
      minFee: 1000n,
      firstValid: 1n,
      lastValid: 1001n,
      genesisID: "testnet-v1.0",
      genesisHash: new Uint8Array(32),
      flatFee: true,
    },
  });
}

describe("AlgorandProofTransactionValidationService", () => {
  function validatePQ(mutate: (txn: algosdk.Transaction) => void = () => {}, signature = pqSignature()) {
    const prepared = createTransaction();
    const adjusted = algosdk.Transaction.fromEncodingData(prepared.toEncodingData());
    adjusted.fee = 3000n;
    mutate(adjusted);
    return AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
      signedTransaction: algosdk.encodeMsgpack(new algosdk.SignedTransaction({ txn: adjusted, pqsig: signature })),
      preparedTransaction: prepared,
      expectedTransactionId: prepared.txID(),
      expectedSenderAddress: TEST_ACCOUNT.addr.toString(), expectedNote: EXPECTED_NOTE,
    });
  }

  it("accepts a native Falcon envelope and leaves the prepared transaction unchanged", () => {
    expect(validatePQ().fee).toBe(3000n);
  });
  it.each([0n, 1000n, 2000n, 3001n, 1000000n])("rejects unapproved Falcon fee %s", fee => {
    expect(() => validatePQ(txn => { txn.fee = fee; })).toThrow("unapproved post-quantum fee");
  });
  it.each([
    ["note", (txn: algosdk.Transaction) => { txn.note = new Uint8Array([1]); }],
    ["round", (txn: algosdk.Transaction) => { txn.lastValid = 2000n; }],
    ["genesis hash", (txn: algosdk.Transaction) => { txn.genesisHash = new Uint8Array(32).fill(1); }],
    ["rekey", (txn: algosdk.Transaction) => { txn.rekeyTo = OTHER_ACCOUNT.addr; }],
    ["receiver", (txn: algosdk.Transaction) => { txn.payment!.receiver = OTHER_ACCOUNT.addr; }],
    ["amount", (txn: algosdk.Transaction) => { txn.payment!.amount = 1n; }],
  ] as const)("rejects a Falcon wallet changing %s", (_label, mutate) => {
    expect(() => validatePQ(mutate)).toThrow("beyond its approved fee");
  });
  it("rejects unknown PQ schemes", () => {
    expect(() => validatePQ(undefined, { ...pqSignature(), sch: new TextEncoder().encode("x1") })).toThrow("Unsupported or empty");
  });
  it("rejects empty simulation signatures", () => {
    expect(() => validatePQ(undefined, { ...pqSignature(), sig: new Uint8Array() })).toThrow("Unsupported or empty");
  });
  it("does not grant a higher fee to an ordinary signature", () => {
    const prepared = createTransaction();
    const changed = createTransaction(); changed.fee = 3000n;
    expect(() => AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
      signedTransaction: changed.signTxn(TEST_ACCOUNT.sk), preparedTransaction: prepared,
      expectedTransactionId: prepared.txID(), expectedSenderAddress: TEST_ACCOUNT.addr.toString(), expectedNote: EXPECTED_NOTE,
    })).toThrow("fee does not match");
  });

  it("accepts signed bytes only when the transaction matches the prepared proof", () => {
    const transaction = createTransaction();

    const decoded =
      AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
        signedTransaction: transaction.signTxn(TEST_ACCOUNT.sk),
        expectedTransactionId: transaction.txID(),
        expectedSenderAddress: TEST_ACCOUNT.addr.toString(),
        expectedNote: EXPECTED_NOTE,
      });

    expect(decoded.txID()).toBe(transaction.txID());
  });

  it("rejects malformed wallet output", () => {
    expect(() =>
      AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
        signedTransaction: new Uint8Array([1, 2, 3]),
        expectedTransactionId: "EXPECTED-TX-ID",
        expectedSenderAddress: TEST_ACCOUNT.addr.toString(),
        expectedNote: EXPECTED_NOTE,
      })
    ).toThrow("malformed signed transaction");
  });

  it("rejects multiple concatenated signed transactions", () => {
    const transaction = createTransaction();
    const signed = transaction.signTxn(TEST_ACCOUNT.sk);
    const concatenated = new Uint8Array(signed.byteLength * 2);
    concatenated.set(signed);
    concatenated.set(signed, signed.byteLength);

    expect(() =>
      AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
        signedTransaction: concatenated,
        expectedTransactionId: transaction.txID(),
        expectedSenderAddress: TEST_ACCOUNT.addr.toString(),
        expectedNote: EXPECTED_NOTE,
      })
    ).toThrow("malformed signed transaction");
  });

  it("rejects a valid signature over a transaction the application did not prepare", () => {
    const expectedTransaction = createTransaction();
    const alteredTransaction = createTransaction(OTHER_ACCOUNT.addr);

    expect(() =>
      AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
        signedTransaction: alteredTransaction.signTxn(TEST_ACCOUNT.sk),
        expectedTransactionId: expectedTransaction.txID(),
        expectedSenderAddress: TEST_ACCOUNT.addr.toString(),
        expectedNote: EXPECTED_NOTE,
      })
    ).toThrow("receiver must equal the sender");
  });

  it("rejects an encoded transaction with no signature", () => {
    const transaction = createTransaction();
    const unsignedEnvelope =
      algosdk.encodeUnsignedSimulateTransaction(transaction);

    expect(() =>
      AlgorandProofTransactionValidationService.decodeAndValidateSignedTransaction({
        signedTransaction: unsignedEnvelope,
        expectedTransactionId: transaction.txID(),
        expectedSenderAddress: TEST_ACCOUNT.addr.toString(),
        expectedNote: EXPECTED_NOTE,
      })
    ).toThrow("without a signature");
  });
});
