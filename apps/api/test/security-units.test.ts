import { describe, expect, it } from "vitest";
import { CredentialVault } from "../src/security/credentials.js";
import { checkCameraEndpoint, isBlockedAddress } from "../src/security/ssrf.js";
import { hashPassword, passwordProblem, verifyPassword } from "../src/security/passwords.js";
import { addMonths } from "../src/lib/subscriptions.js";

const key = (n: number) => `${n}:${Buffer.alloc(32, n).toString("base64")}`;

describe("credential vault (AES-256-GCM)", () => {
  it("round-trips and never stores plaintext", () => {
    const v = new CredentialVault(key(1));
    const sealed = v.seal(JSON.stringify({ username: "admin", password: "cam-pass-123" }), "t1:c1");
    expect(sealed.ciphertext.toString("utf8")).not.toContain("cam-pass-123");
    expect(JSON.parse(v.open(sealed, "t1:c1")).password).toBe("cam-pass-123");
  });

  it("refuses ciphertext moved to another camera (AAD binding) or tampered with", () => {
    const v = new CredentialVault(key(1));
    const sealed = v.seal("secret", "t1:c1");
    expect(() => v.open(sealed, "t2:c9")).toThrow();
    sealed.ciphertext[0] = sealed.ciphertext[0]! ^ 0xff;
    expect(() => v.open(sealed, "t1:c1")).toThrow();
  });

  it("supports key rotation: new data uses the newest key, old data stays readable", () => {
    const old = new CredentialVault(key(1)).seal("legacy", "a");
    const rotated = new CredentialVault(`${key(1)},${key(2)}`);
    expect(rotated.open(old, "a")).toBe("legacy");
    expect(rotated.seal("new", "a").keyVersion).toBe(2);
  });

  it("rejects malformed key configuration", () => {
    expect(() => new CredentialVault("1:short")).toThrow();
  });
});

describe("SSRF guard for camera endpoints", () => {
  it.each(["127.0.0.1", "10.1.2.3", "192.168.1.64", "172.20.0.5", "169.254.169.254", "100.64.1.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:192.168.1.1"])(
    "blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["::ffff:7f00:1", "::ffff:ac12:5", "0:0:0:0:0:0:0:1", "0:0:0:0:0:ffff:7f00:1", "2002:7f00:1::", "2001::1", "fec0::1", "64:ff9b::a00:1", "fe80::1%eth0"])(
    "blocks other spellings of private addresses: %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "49.36.10.20", "2405:200::1"])("allows public %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));

  it("blocks host names that resolve to private addresses (DNS tricks)", async () => {
    const r = await checkCameraEndpoint("cam.attacker.example", 554, async () => ["93.184.216.34", "10.0.0.5"]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("private_address");
  });

  it("blocks non-camera ports and bad host strings", async () => {
    expect((await checkCameraEndpoint("8.8.8.8", 22)).ok).toBe(false);
    expect((await checkCameraEndpoint("8.8.8.8", 5432)).ok).toBe(false);
    expect((await checkCameraEndpoint("bad host/../", 554)).ok).toBe(false);
  });

  it("allows a public camera on 554", async () => {
    expect((await checkCameraEndpoint("cam.example", 554, async () => ["49.36.10.20"])).ok).toBe(true);
  });
});

describe("passwords", () => {
  it("hashes with Argon2id and verifies", async () => {
    const h = await hashPassword("Some-Pass-123");
    expect(h).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(h, "Some-Pass-123")).toBe(true);
    expect(await verifyPassword(h, "wrong")).toBe(false);
    expect(await verifyPassword(null, "anything")).toBe(false);
  });

  it("enforces the password policy", () => {
    expect(passwordProblem("short")).not.toBeNull();
    expect(passwordProblem("alllowercaseletters")).not.toBeNull();
    expect(passwordProblem("Password-123456")).not.toBeNull();
    expect(passwordProblem("Priya-Pass-2026", "priya@x.com")).not.toBeNull();
    expect(passwordProblem("Good-Long-Pass-9")).toBeNull();
  });
});

describe("billing period maths", () => {
  it("clamps month ends", () => {
    expect(addMonths(new Date("2026-01-31T00:00:00Z"), 1).toISOString()).toBe("2026-02-28T00:00:00.000Z");
    expect(addMonths(new Date("2026-03-15T00:00:00Z"), 12).toISOString()).toBe("2027-03-15T00:00:00.000Z");
  });
});
