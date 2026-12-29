import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse } from "@simplewebauthn/server";
import { check, digest } from "./protection.mjs";
import { isIP } from "node:net";

export function passkeys(origin, db) {
  if (!origin) return null;
  const url = new URL(origin);
  const rpID = url.hostname;
  check(url.protocol === "https:" && origin === url.origin && !isIP(rpID) && rpID.includes("."), "config");
  const handle = user => new TextEncoder().encode(user.id);
  const binding = (scope, challenge) => digest("webauthn/" + scope + "/" + challenge);
  return {
    async options(scope, user, now) {
      const options = user ? await generateRegistrationOptions({
        rpID, rpName:"Kernel", userID:handle(user), userName:user.email,
        attestationType:"none", authenticatorSelection:{residentKey:"required",userVerification:"required"},
        excludeCredentials:user.passkey ? [{id:user.passkey.id}] : []
      }) : await generateAuthenticationOptions({rpID, userVerification:"required"});
      db.prepare("INSERT INTO proofs VALUES(?,?,?)").run(binding(scope, options.challenge), "key", now+120000);
      return {options};
    },
    async finish(scope, user, input, register, now) {
      const used = db.prepare("DELETE FROM proofs WHERE scope=? AND expires>? AND proof='key'")
        .run(binding(scope,input.challenge),now);
      check(used.changes === 1 && user);
      try {
        const response = JSON.parse(input.credential);
        const expected = { response, expectedChallenge:input.challenge, expectedOrigin:origin, expectedRPID:rpID,
          requireUserVerification:true };
        if (register) {
          const result = await verifyRegistrationResponse(expected);
          check(result.verified);
          const {id,publicKey,counter} = result.registrationInfo.credential;
          check(!db.prepare("SELECT id FROM users WHERE json_extract(body,'$.passkey.id')=?").get(id));
          user.passkey = {id,publicKey:Buffer.from(publicKey).toString("base64url"), counter};
        } else {
          const key = user.passkey;
          check(key && response.id === key.id && response.response.userHandle === Buffer.from(handle(user)).toString("base64url"));
          const result = await verifyAuthenticationResponse({...expected, credential:{
            id:key.id, publicKey:new Uint8Array(Buffer.from(key.publicKey,"base64url")), counter:key.counter
          }});
          check(result.verified);
          key.counter = result.authenticationInfo.newCounter;
        }
      } catch { check(false); }
    }
  };
}
