import algosdk from "algosdk";
import type { SignedTransaction, Transaction } from "algosdk";
import {
  ADV_FALCON_PROOF_TRANSACTION_FEE_MICROALGOS,
  ADV_PROOF_TRANSACTION_FEE_MICROALGOS,
  AlgorandTransactionPolicyService,
} from "./AlgorandTransactionPolicyService";

export type AlgorandProofTransactionValidationInput = {
  transaction: Transaction;
  pqSignature?: SignedTransaction["pqsig"];
  expectedTransactionId: string;
  expectedSenderAddress: string;
  expectedNote: Uint8Array;
};

export type AlgorandProofTransactionValidationResult = {
  valid: boolean;
  errors: string[];
};

export type AlgorandSignedProofTransactionValidationInput = Omit<
  AlgorandProofTransactionValidationInput,
  "transaction" | "pqSignature"
> & {
  signedTransaction: Uint8Array;
  preparedTransaction?: Transaction;
};

export class AlgorandProofTransactionValidationService {
  static validateTransaction(
    input: AlgorandProofTransactionValidationInput
  ): AlgorandProofTransactionValidationResult {
    const errors = [
      ...AlgorandTransactionPolicyService.validate({
        transaction: input.transaction,
        expectedSenderAddress: input.expectedSenderAddress,
        expectedNote: input.expectedNote,
        signatureKind: input.pqSignature ? "falcon" : undefined,
      }).errors,
    ];

    // Structural checks only. Algod remains responsible for cryptographic
    // signature verification and rekeyed-account authorization, as for Ed25519.
    if (input.pqSignature && (
      input.pqSignature.sch.length !== 2 ||
      input.pqSignature.sch[0] !== 102 || // "f"
      input.pqSignature.sch[1] !== 49 || // "1"
      !input.pqSignature.pk.length ||
      !input.pqSignature.sig.length
    )) {
      errors.push("Unsupported or empty post-quantum signature envelope.");
    }

    if (input.transaction.txID() !== input.expectedTransactionId) {
      errors.push(
        "Transaction ID does not match the expected ADv proof transaction."
      );
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  static assertValidTransaction(
    input: AlgorandProofTransactionValidationInput
  ): void {
    const result = this.validateTransaction(input);

    if (!result.valid) {
      throw new Error(
        `Algorand transaction rejected by ADv proof validation: ${result.errors.join(
          " "
        )}`
      );
    }
  }

  static decodeAndValidateSignedTransaction(
    input: AlgorandSignedProofTransactionValidationInput
  ): Transaction {
    let decoded;

    try {
      decoded = algosdk.decodeSignedTransaction(input.signedTransaction);
    } catch {
      throw new Error(
        "Wallet returned a malformed signed transaction. Nothing was submitted."
      );
    }

    if (!decoded.sig && !decoded.msig && !decoded.lsig && !decoded.pqsig) {
      throw new Error(
        "Wallet returned a transaction without a signature. Nothing was submitted."
      );
    }

    // Pera may adjust only the fee for Falcon signing. Compare a copy with
    // that one field restored; txID commits to every other transaction field.
    let expectedTransactionId = input.expectedTransactionId;
    if (decoded.pqsig && input.preparedTransaction) {
      const prepared = input.preparedTransaction;
      if (
        prepared.txID() !== input.expectedTransactionId ||
        prepared.fee !== ADV_PROOF_TRANSACTION_FEE_MICROALGOS ||
        decoded.txn.fee !== ADV_FALCON_PROOF_TRANSACTION_FEE_MICROALGOS
      ) {
        throw new Error("Wallet returned an unapproved post-quantum fee adjustment.");
      }
      const normalized = algosdk.Transaction.fromEncodingData(
        decoded.txn.toEncodingData()
      );
      normalized.fee = prepared.fee;
      if (normalized.txID() !== input.expectedTransactionId) {
        throw new Error("Wallet changed the prepared proof transaction beyond its approved fee.");
      }
      expectedTransactionId = decoded.txn.txID();
    }

    this.assertValidTransaction({
      transaction: decoded.txn,
      pqSignature: decoded.pqsig,
      expectedTransactionId,
      expectedSenderAddress: input.expectedSenderAddress,
      expectedNote: input.expectedNote,
    });

    return decoded.txn;
  }
}
