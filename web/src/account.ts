import { preferences } from "./preferences";

export const avatars = { leaf: "🌿", moon: "🌙", sun: "☀️", star: "⭐", wave: "🌊", fox: "🦊" };
export type Profile = { name: string; avatar: keyof typeof avatars };
export interface Account extends Profile {
  email: string;
  backup: string;
  cloud: boolean;
  totp: boolean;
  passkeysEnabled: boolean;
  passkey: boolean;
  remaining: number;
  sessions: { id: string; current: boolean; device: string; seen: number }[];
  events: { action: string; time: number }[];
}
export interface AccountReply {
  origin?: string;
  persistent?: boolean;
  signedIn?: boolean;
  error?: string;
  account?: Account;
  requested?: boolean;
  hint?: string;
  codes?: string[];
  challenge?: string;
  secret?: string;
  uri?: string;
}

export function readProfile(): Profile {
  try {
    const data = JSON.parse(preferences.getItem("kernel.profile") || "null");
    if (typeof data?.name === "string" && Object.hasOwn(avatars, data.avatar)) return data;
  } catch { /* Use Community defaults. */ }
  return { name: "Пользователь", avatar: "leaf" };
}

export function saveProfile(profile: Profile) {
  preferences.setItem("kernel.profile", JSON.stringify(profile));
  window.dispatchEvent(new Event("kernel-profile"));
}
