import { AsyncLocalStorage } from "node:async_hooks";

/** Parts of one sign-in email. The send callbacks fill this record. */
export type SignInDraft = {
  origin: string;
  url?: string;
  code?: string;
};

/** Holds the link and the code until both plugins return. */
export const signInDraft = new AsyncLocalStorage<SignInDraft>();
