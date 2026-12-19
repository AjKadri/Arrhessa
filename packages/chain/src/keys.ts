import { Bip39, EnglishMnemonic, Slip10, Slip10Curve, stringToPath } from "@cosmjs/crypto";

/** The private key at the standard Cosmos path. */
export async function keyFromMnemonic(mnemonic: string, index = 0): Promise<Uint8Array> {
  const seed = await Bip39.mnemonicToSeed(new EnglishMnemonic(mnemonic));
  const path = stringToPath(`m/44'/118'/0'/0/${index}`);
  return Slip10.derivePath(Slip10Curve.Secp256k1, seed, path).privkey;
}
