/* Type declarations for the Noise and libsodium packages, which ship none. Only what this package uses. */

declare module 'noise-handshake' {
  interface Keypair {
    publicKey: Buffer;
    secretKey: Buffer;
  }
  class NoiseState {
    constructor(pattern: 'IK' | 'XXpsk0' | 'XX' | 'NN' | 'XK' | 'NNpsk0', initiator: boolean, staticKeypair?: Keypair | null, opts?: { psk?: Buffer });
    initialise(prologue: Buffer, remoteStatic?: Buffer): void;
    send(payload?: Buffer): Buffer;
    recv(message: Buffer): Buffer;
    complete: boolean;
    rs: Buffer | null;
    tx: Buffer | null;
    rx: Buffer | null;
    hash: Buffer | null;
    s: Keypair;
  }
  export = NoiseState;
}

declare module 'noise-handshake/cipher.js' {
  class CipherState {
    constructor(key?: Buffer);
    nonce: number;
    encrypt(plaintext: Buffer, ad?: Buffer): Buffer;
    decrypt(ciphertext: Buffer, ad?: Buffer): Buffer;
    _clear(): void;
  }
  export = CipherState;
}

declare module 'noise-handshake/dh.js' {
  export function generateKeyPair(secretKey?: Buffer): { publicKey: Buffer; secretKey: Buffer };
}

declare module 'sodium-universal' {
  export function randombytes_buf(out: Buffer): void;
  export function crypto_generichash(out: Buffer, input: Buffer, key?: Buffer): void;
  export function sodium_memzero(buf: Buffer): void;
  export function crypto_scalarmult_base(out: Buffer, secretKey: Buffer): void;
  export function sodium_memcmp(a: Buffer, b: Buffer): boolean;
}
