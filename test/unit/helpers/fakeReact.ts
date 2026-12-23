/**
 * Tiny hook runtime for exercising React hooks without a DOM. It preserves the only things
 * these hooks rely on: stable refs/setters, dependency-checked callbacks/memos and effect
 * setup/cleanup between renders.
 */
type Deps = readonly unknown[] | undefined;

interface StateSlot {
  kind: "state";
  value: unknown;
  setter: (next: unknown) => void;
}

interface RefSlot {
  kind: "ref";
  ref: { current: unknown };
}

interface MemoSlot {
  kind: "callback" | "memo";
  deps: Deps;
  value: unknown;
}

interface EffectSlot {
  kind: "effect";
  deps: Deps;
  cleanup: (() => void) | undefined;
}

type Slot = StateSlot | RefSlot | MemoSlot | EffectSlot;

interface PendingEffect {
  slot: EffectSlot;
  effect: () => void | (() => void);
}

function depsEqual(left: Deps, right: Deps): boolean {
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (!Object.is(left[index], right[index])) return false;
  }
  return true;
}

class HookRuntime {
  private slots: Slot[] = [];
  private index = 0;
  private pendingEffects: PendingEffect[] = [];

  render<T>(component: () => T): T {
    this.index = 0;
    const result = component();
    for (const pending of this.pendingEffects.splice(0)) {
      pending.slot.cleanup?.();
      pending.slot.cleanup = pending.effect() ?? undefined;
    }
    return result;
  }

  unmount(): void {
    for (const slot of this.slots) {
      if (slot.kind === "effect") {
        slot.cleanup?.();
        slot.cleanup = undefined;
      }
    }
  }

  nextSlot<TSlot extends Slot>(create: () => TSlot): TSlot {
    const slotIndex = this.index++;
    const existing = this.slots[slotIndex];
    if (existing) return existing as TSlot;
    const created = create();
    this.slots[slotIndex] = created;
    return created;
  }

  queueEffect(slot: EffectSlot, effect: () => void | (() => void)): void {
    this.pendingEffects.push({ slot, effect });
  }
}

let activeRuntime: HookRuntime | null = null;

export function createFakeReactHarness() {
  const runtime = new HookRuntime();
  activeRuntime = runtime;
  return {
    render<T>(component: () => T): T {
      activeRuntime = runtime;
      return runtime.render(component);
    },
    unmount(): void {
      activeRuntime = runtime;
      runtime.unmount();
    },
  };
}

function current(): HookRuntime {
  if (!activeRuntime) throw new Error("fake React runtime is not active");
  return activeRuntime;
}

export function useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
  const runtime = current();
  const slot = runtime.nextSlot<StateSlot>(() => {
    const created: StateSlot = {
      kind: "state",
      value: typeof initial === "function" ? (initial as () => T)() : initial,
      setter: (next) => {
        created.value =
          typeof next === "function" ? (next as (prev: T) => T)(created.value as T) : next;
      },
    };
    return created;
  });
  return [slot.value as T, slot.setter as (next: T | ((prev: T) => T)) => void];
}

export function useRef<T>(initial: T): { current: T } {
  const runtime = current();
  const slot = runtime.nextSlot<RefSlot>(() => ({
    kind: "ref",
    ref: { current: initial },
  }));
  return slot.ref as { current: T };
}

export function useCallback<T extends Function>(callback: T, deps: Deps): T {
  const runtime = current();
  const slot = runtime.nextSlot<MemoSlot>(() => ({
    kind: "callback",
    deps,
    value: callback,
  }));
  if (!depsEqual(slot.deps, deps)) {
    slot.deps = deps;
    slot.value = callback;
  }
  return slot.value as T;
}

export function useMemo<T>(factory: () => T, deps: Deps): T {
  const runtime = current();
  const slot = runtime.nextSlot<MemoSlot>(() => ({
    kind: "memo",
    deps: undefined,
    value: undefined,
  }));
  if (!depsEqual(slot.deps, deps)) {
    slot.deps = deps;
    slot.value = factory();
  }
  return slot.value as T;
}

export function useEffect(effect: () => void | (() => void), deps?: Deps): void {
  const runtime = current();
  const slot = runtime.nextSlot<EffectSlot>(() => ({
    kind: "effect",
    deps: undefined,
    cleanup: undefined,
  }));
  if (!depsEqual(slot.deps, deps)) {
    slot.deps = deps;
    runtime.queueEffect(slot, effect);
  }
}
