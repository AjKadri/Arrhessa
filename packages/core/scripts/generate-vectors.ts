// Writes spec/vectors.json. The private keys here are TEST KEYS ONLY: never fund them.
import { writeFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { digest, encodeIou, sign, U128_MAX, U64_MAX, verify, type IouFields } from "../src/index.ts";

const TEST_KEY = new Uint8Array(32).fill(0x11);
const OTHER_TEST_KEY = new Uint8Array(32).fill(0x22);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

const base: IouFields = {
  chainId: "mechain_400-1",
  contract: "me1testcontract0000000000000000000000000",
  passportId: 1n,
  payee: "me1testpayee0000000000000000000000000000",
  cumulativeAmount: 7_000_000n,
  seq: 7n,
};

type Tamper = "high_s" | "wrong_pubkey";

const cases: [name: string, change: Partial<IouFields>, tamper?: Tamper][] = [
  ["typical", {}],
  ["cumulative_zero", { cumulativeAmount: 0n, seq: 1n }],
  ["empty_strings_and_zeros", { chainId: "", contract: "", passportId: 0n, payee: "", cumulativeAmount: 0n, seq: 0n }],
  ["max_u128_amount", { cumulativeAmount: U128_MAX }],
  ["max_u64_seq_and_passport_id", { passportId: U64_MAX, seq: U64_MAX }],
  ["unicode_payee", { payee: "payee-é-支払-🚀" }],
  ["long_contract_address", { contract: "me1" + "q".repeat(300) }],
  ["high_s_signature", {}, "high_s"],
  ["wrong_pubkey", {}, "wrong_pubkey"],
];

const vectors = cases.map(([name, change, tamper]) => {
  const fields = { ...base, ...change };
  let { signature, pubkey } = sign(fields, TEST_KEY);
  if (tamper === "high_s") {
    const { r, s } = secp256k1.Signature.fromBytes(signature, "compact");
    signature = new secp256k1.Signature(r, secp256k1.Point.Fn.ORDER - s).toBytes("compact");
  }
  if (tamper === "wrong_pubkey") pubkey = secp256k1.getPublicKey(OTHER_TEST_KEY, true);

  const valid = verify(fields, signature, pubkey);
  if (valid === Boolean(tamper)) throw new Error(`${name}: unexpected verify result ${valid}`);

  return {
    name,
    inputs: {
      chain_id: fields.chainId,
      contract: fields.contract,
      passport_id: fields.passportId.toString(),
      payee: fields.payee,
      cumulative_amount: fields.cumulativeAmount.toString(),
      seq: fields.seq.toString(),
    },
    encoded_hex: hex(encodeIou(fields)),
    digest_hex: hex(digest(fields)),
    test_private_key_hex: hex(TEST_KEY),
    signature_hex: hex(signature),
    pubkey_hex: hex(pubkey),
    valid,
  };
});

const file = {
  warning: "TEST KEYS ONLY. These private keys are public; never fund or reuse them.",
  status: "DRAFT",
  format: "spec/iou.md",
  cases: vectors,
};
const out = new URL("../../../spec/vectors.json", import.meta.url);
writeFileSync(out, JSON.stringify(file, null, 2) + "\n");
console.log(`wrote ${vectors.length} vectors`);
