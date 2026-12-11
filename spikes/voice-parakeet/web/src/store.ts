import { useSyncExternalStore } from "react";

export type Store<T> = {
  get: () => T;
  set: (next: T | ((prev: T) => T)) => void;
  subscribe: (fn: () => void) => () => void;
  use: () => T;
};

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const subs = new Set<() => void>();
  const get = () => state;
  const subscribe = (fn: () => void) => {
    subs.add(fn);
    return () => {
      subs.delete(fn);
    };
  };
  return {
    get,
    subscribe,
    set(next) {
      state = typeof next === "function" ? (next as (p: T) => T)(state) : next;
      for (const fn of subs) fn();
    },
    use: () => useSyncExternalStore(subscribe, get),
  };
}
