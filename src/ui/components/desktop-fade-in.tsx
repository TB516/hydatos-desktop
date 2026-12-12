import { useAtomValue } from "@effect/atom-react";
import * as Adw from "@gtkx/gi/adw";
import type * as Gtk from "@gtkx/gi/gtk";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { revealDeadline } from "../../state/desktop-reveal.ts";

// A soft ease-out, long enough that the desktop settles in rather than pops.
const FADE_IN_MS = 320;

type Reveal = {
  /** The group that windows starting to wait now join. */
  readonly group: number;
  /** The group's windows, and whether each is ready to show. */
  readonly waiting: ReadonlyMap<string, boolean>;
  /** The windows that may show. */
  readonly shown: ReadonlySet<string>;
};

type RevealActions = {
  readonly join: (id: string) => void;
  readonly ready: (id: string) => void;
  readonly leave: (id: string) => void;
};

const RevealContext = createContext<{
  readonly shown: ReadonlySet<string>;
  readonly actions: RevealActions;
} | null>(null);

/** Shows the waiting group once its windows are all ready, or with `force`, as they are. */
function showGroup(reveal: Reveal, force: boolean): Reveal {
  const readiness = [...reveal.waiting.values()];

  if (readiness.length === 0 || (!force && !readiness.every(Boolean))) {
    return reveal;
  }

  return {
    group: reveal.group + 1,
    waiting: new Map(),
    shown: new Set([...reveal.shown, ...reveal.waiting.keys()]),
  };
}

/**
 * Fades the desktop windows inside it, like the bar and wallpapers, in together. Windows that
 * start waiting before the rest have shown join one group, which fades in once every one of them
 * has mapped and is ready, like a wallpaper that's decoded, or 500ms after the first one started
 * waiting, so a slow wallpaper never holds up the desktop. A monitor plugged in later fades in as a
 * group of its own.
 */
export function DesktopReveal(props: { children: ReactNode; deadlineMs?: number | undefined }) {
  const [reveal, setReveal] = useState<Reveal>(() => ({
    group: 0,
    waiting: new Map(),
    shown: new Set(),
  }));

  const actions = useMemo<RevealActions>(
    () => ({
      join: (id) =>
        setReveal((current) => ({ ...current, waiting: new Map(current.waiting).set(id, false) })),
      ready: (id) =>
        setReveal((current) =>
          current.waiting.has(id)
            ? showGroup({ ...current, waiting: new Map(current.waiting).set(id, true) }, false)
            : current,
        ),
      leave: (id) =>
        setReveal((current) => {
          const waiting = new Map(current.waiting);
          const shown = new Set(current.shown);
          const wasWaiting = waiting.delete(id);
          shown.delete(id);
          // Every waiting window left: retire this group so a new one gets a fresh deadline.
          if (wasWaiting && waiting.size === 0) {
            return { group: current.group + 1, waiting, shown };
          }
          // The rest may have only been waiting on this one.
          return showGroup({ ...current, waiting, shown }, false);
        }),
    }),
    [],
  );

  const showLateGroup = useCallback(
    (group: number) =>
      setReveal((current) => (current.group === group ? showGroup(current, true) : current)),
    [],
  );

  const context = useMemo(() => ({ shown: reveal.shown, actions }), [reveal.shown, actions]);

  return (
    <RevealContext value={context}>
      {props.children}
      {reveal.waiting.size > 0 && (
        <RevealDeadline
          key={reveal.group}
          group={reveal.group}
          deadlineMs={props.deadlineMs}
          onPassed={showLateGroup}
        />
      )}
    </RevealContext>
  );
}

/** Runs `onPassed` once `group` has waited as long as it may. */
function RevealDeadline(props: {
  group: number;
  deadlineMs: number | undefined;
  onPassed: (group: number) => void;
}) {
  const isPassed = AsyncResult.isSuccess(
    useAtomValue(revealDeadline(props.group, props.deadlineMs)),
  );
  const { group, onPassed } = props;

  useEffect(() => {
    if (isPassed) {
      onPassed(group);
    }
  }, [isPassed, group, onPassed]);

  return null;
}

/**
 * Fades a desktop window in once it maps and `isReady`, along with the rest of its group in
 * `DesktopReveal`, instead of snapping it onto the screen in one frame. Outside one, it fades in
 * on its own once ready. Call `hide` with the window from its ref, before GTK first shows it, and
 * spread `onMap` onto it. `isShown` turns true as it starts fading in.
 *
 * The fade is an `Adw.TimedAnimation` on the window's opacity, which skips straight to shown when
 * the system turns animations off, so nothing stays hidden.
 */
export function useDesktopFadeIn(isReady: boolean) {
  const id = useId();
  const reveal = useContext(RevealContext);
  const actions = reveal?.actions;
  const windowRef = useRef<Gtk.Window | null>(null);
  const [isMapped, setIsMapped] = useState(false);
  const isShown = isMapped && (reveal === null ? isReady : reveal.shown.has(id));

  useEffect(() => {
    if (actions === undefined) {
      return;
    }

    actions.join(id);
    return () => actions.leave(id);
  }, [actions, id]);

  useEffect(() => {
    if (isMapped && isReady) {
      actions?.ready(id);
    }
  }, [actions, id, isMapped, isReady]);

  useEffect(() => {
    const window = windowRef.current;

    if (!isShown || window === null) {
      return;
    }

    const animation = new Adw.TimedAnimation({
      widget: window,
      valueFrom: window.getOpacity(),
      valueTo: 1,
      duration: FADE_IN_MS,
      easing: Adw.Easing.EASE_OUT_CUBIC,
      target: Adw.PropertyAnimationTarget.new(window, "opacity"),
    });
    animation.play();

    return () => animation.pause();
  }, [isShown]);

  // Clear from the first frame, so it never flashes at full strength. A ref callback runs again
  // with the same window when its dependencies change, which mustn't hide it again.
  const hide = useCallback((window: Gtk.Window | null) => {
    if (window !== null && window !== windowRef.current) {
      windowRef.current = window;
      window.setOpacity(0);
    }
  }, []);

  return { hide, isShown, onMap: () => setIsMapped(true) };
}
