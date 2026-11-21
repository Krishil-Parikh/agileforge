// ULID-style ids: 48-bit time + 80-bit randomness, Crockford base32, lexicographically sortable.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let lastTime = 0;
let lastRand: number[] = [];

function randomChars(n: number): number[] {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(bytes, (b) => b % 32);
}

/** Monotonic ULID: ids created in the same millisecond still sort in creation order. */
export function ulid(now: number = Date.now()): string {
  let rand: number[];
  if (now === lastTime) {
    rand = [...lastRand];
    for (let i = rand.length - 1; i >= 0; i--) {
      if (rand[i]! < 31) {
        rand[i]!++;
        break;
      }
      rand[i] = 0;
    }
  } else {
    rand = randomChars(16);
  }
  lastTime = now;
  lastRand = rand;
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  return time + rand.map((r) => ALPHABET[r]).join("");
}

/** Prefixed id, e.g. `newId("ckpt")` → `ckpt_01J…`. */
export function newId(prefix: string): string {
  return `${prefix}_${ulid()}`;
}

/** Random URL-safe token (for bearer auth). */
export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return Buffer.from(b).toString("base64url");
}
