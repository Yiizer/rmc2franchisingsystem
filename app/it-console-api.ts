'use client';
import { createContext, useContext } from 'react';
import { api } from './operations-common';

// One request helper for every IT console screen (Task 5 review): the app's api(), plus "a 401 means the session ended",
// which signs the console out once instead of leaving each screen on "Couldn't load …".
export type ItApi = <T>(path: string, body?: unknown) => Promise<T>;

/** The helper bound to one console session: on the first 401 it calls `onExpired`, then keeps rejecting as api() does. */
export function makeItApi(onExpired: () => void): ItApi {
  let expired = false;
  return async <T,>(path: string, body?: unknown) => {
    try { return await api<T>(path, body); }
    catch (error) {
      if ((error as { status?: number }).status === 401 && !expired) { expired = true; onExpired(); }
      throw error;
    }
  };
}

/** Falls back to the plain api() outside the console (a screen rendered on its own, for instance in a test). */
export const ItApiContext = createContext<ItApi>(api);
/** Console screens call this instead of importing api() directly. */
export const useItApi = () => useContext(ItApiContext);
