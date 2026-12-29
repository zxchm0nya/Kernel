import { randomBytes, createCipheriv, createDecipheriv, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { TOTP, Secret } from "otpauth";

const derive = promisify(scrypt);
export const random = (bytes = 32) => randomBytes(bytes).toString("base64url");
export const digest = value => createHash("sha256").update(value).digest("hex");
export class AccountError extends Error {
  constructor(code = "invalid") { super(code); this.code = code; }
}
export function check(value, code) {
  if (!value) throw new AccountError(code);
}

export async function hash(password, salt = random(16)) {
  const key = await derive(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 ** 2 });
  return { salt, value: key.toString("base64") };
}

export async function matches(password, stored) {
  const candidate = await hash(password, stored?.salt);
  return !!stored && timingSafeEqual(Buffer.from(candidate.value), Buffer.from(stored.value));
}

export async function newPassword(input, other) {
  check(typeof input.next === "string" && input.next.trim().length >= 15 && input.next.length <= 256, "length");
  check(input.next === input.confirm, "confirmation");
  if (other) check(!await matches(input.next, other), "different");
  return hash(input.next);
}

export function seal(key, id, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function open(key, id, data) {
  const bytes = Buffer.from(data, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
}

function authenticator(email, secret) {
  return new TOTP({ issuer: "Kernel", label: email, algorithm: "SHA1", digits: 6, period: 30, secret });
}

export function enroll(key, user, session, now) {
  const otp = authenticator(user.email, new Secret({ size: 20 }));
  const secret = otp.secret.base32;
  const challenge = random();
  user.pending = { encrypted: seal(key, user.id, secret), session, until: now + 600000, proof: digest(challenge) };
  return { secret, uri: otp.toString(), challenge };
}

function counter(key, user, encrypted, token, now) {
  check(/^\d{6}$/.test(token));
  const otp = authenticator(user.email, open(key, user.id, encrypted));
  const delta = otp.validate({ token, timestamp: now, window: 1 });
  check(delta !== null);
  return Math.floor(now / 30000) + delta;
}

export function activate(key, user, session, input, now) {
  const p = user.pending;
  check(p?.session === session && p.until > now && p.proof === digest(input.challenge));
  user.last = counter(key, user, p.encrypted, input.factor, now);
  user.totp = p.encrypted;
  delete user.pending;
}

export function issueCodes(user) {
  const codes = Array.from({ length: 10 }, () => random(16));
  user.codes = codes.map(digest);
  return { codes };
}

export function verifyFactor(key, user, token, now) {
  if (!user.totp) return;
  const i = user.codes.indexOf(digest(token));
  if (i >= 0) {
    user.codes.splice(i, 1);
    return;
  }
  const step = counter(key, user, user.totp, token, now);
  check(step > user.last);
  user.last = step;
}
