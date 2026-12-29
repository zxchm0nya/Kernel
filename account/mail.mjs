import { check } from "./protection.mjs";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export function resend(from, key, transport = fetch) {
  check(from && !/[\r\n]/.test(from) && key && !/\s/.test(key), "config");
  return async (to,text) => {
    const headers = { Authorization:"Bearer " + key, "Content-Type":"application/json",
      "Idempotency-Key":randomUUID() };
    const body = JSON.stringify({from,to:[to],subject:"Kernel · Безопасность аккаунта",text});
    for (let attempt=0; attempt<2; attempt++) {
      const response = await transport("https://api.resend.com/emails", {
        headers, body, method:"POST", redirect:"error", signal:AbortSignal.timeout(10000)
      }).catch(() => null);
      if (response?.ok) return;
      if (attempt || (response && response.status < 500)) throw Error("mail");
      await wait(500);
    }
  };
}
