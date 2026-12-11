import { addressOf, publicKeyOf } from "@arrhessa/core";
import { Bip39, EnglishMnemonic, Random, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";

export const newMnemonic = (): string => Bip39.encode(Random.getBytes(16)).toString();

export interface Wallet {
  address: string;
  privateKey: Uint8Array;
}

/** The standard Cosmos derivation with the `me` prefix. */
export async function walletFrom(mnemonic: string): Promise<Wallet> {
  const seed = await Bip39.mnemonicToSeed(new EnglishMnemonic(mnemonic));
  const { privkey } = Slip10.derivePath(
    Slip10Curve.Secp256k1,
    seed,
    stringToPath("m/44'/118'/0'/0/0"),
  );
  return { address: addressOf(publicKeyOf(privkey)), privateKey: privkey };
}
