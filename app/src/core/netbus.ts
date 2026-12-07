// The network's state for the screen: resilientFetch reports into it, components subscribe.
import type { NetStatus } from './net.ts';

type Listener = (s: NetStatus) => void;
const listeners = new Set<Listener>();
let current: NetStatus = { state: 'ok', endpoint: '', at: 0 };

export const netBus = {
  emit(s: NetStatus) {
    current = s;
    for (const l of listeners) l(s);
  },
  get(): NetStatus {
    return current;
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};
