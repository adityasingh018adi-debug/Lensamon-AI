import { hash, verify, Algorithm } from "@node-rs/argon2";

// OWASP-recommended Argon2id parameters (19 MiB, t=2, p=1).
const OPTIONS = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string) => hash(password, OPTIONS);

// Verifying against this when the user does not exist keeps login timing uniform,
// so response time does not reveal which emails are registered.
let dummyHash: Promise<string> | undefined;

export async function verifyPassword(storedHash: string | null | undefined, password: string): Promise<boolean> {
  if (!storedHash) {
    dummyHash ??= hashPassword("timing-equaliser-not-a-real-password");
    await verify(await dummyHash, password).catch(() => false);
    return false;
  }
  return verify(storedHash, password).catch(() => false);
}

/** Returns a human-readable problem, or null if the password is acceptable. */
export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < 10) return "Password must be at least 10 characters.";
  if (password.length > 128) return "Password must be at most 128 characters.";
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(password)).length;
  if (classes < 3) return "Use at least three of: lowercase, uppercase, numbers, symbols.";
  if (email && password.toLowerCase().includes(email.split("@")[0]!.toLowerCase())) return "Password must not contain your email name.";
  if (/^(password|lensmon|qwerty|12345)/i.test(password)) return "Password is too common.";
  return null;
}
