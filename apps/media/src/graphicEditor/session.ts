import { createStore } from "zustand/vanilla";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { Details } from "./fill";
import type { Work } from "./model";

// One graphic on the screen: its changes, how to undo them, and which template it came from. Nothing here is stored anywhere.

/** `team` is null for a starter, which nobody can save over. */
export type Source = { name: string; team: { templateId: Id<"graphicTemplates">; versionId: Id<"graphicTemplateVersions">; revision: number } | null };

/** What the person chose under Details. A detail that is not here was never chosen. */
export type Picked = Partial<Details>;

type State = {
  source: Source;
  work: Work;
  /** The graphic as it was opened or last saved. */
  kept: Work;
  picked: Picked;
  /** The details as they were at first or when the graphic was last saved. */
  keptPicked: Picked;
  past: readonly Work[];
  /** The movement that is still going on. Everything in one drag, or one move of a slider, is undone together. */
  movement: string | null;
  selected: number | null;
};

const MAX_STEPS = 100;

export type Session = ReturnType<typeof createSession>;

export function createSession(source: Source, work: Work, picked: Picked = {}) {
  const store = createStore<State>(() => ({ source, work, kept: work, picked, keptPicked: picked, past: [], movement: null, selected: null }));
  return {
    store,
    change(next: Work, movement: string | null = null) {
      store.setState(state => {
        if (next === state.work) return state;
        const goesOn = movement !== null && movement === state.movement;
        return { work: next, movement, past: goesOn ? state.past : [...state.past, state.work].slice(-MAX_STEPS) };
      });
    },
    /** The drag, the slider or the typing has ended: what comes next is a step of its own. */
    settle() { store.setState({ movement: null }); },
    undo() { store.setState(({ past, work: now }) => ({ work: past.at(-1) ?? now, past: past.slice(0, -1), movement: null })); },
    select(selected: number | null) { store.setState({ selected, movement: null }); },
    pick(change: Picked) { store.setState(({ picked: now }) => ({ picked: { ...now, ...change } })); },
    /** The event the screen starts with. It is set once, never over a choice, and is no change of the person's. */
    guess(event: Details["event"]) {
      store.setState(state => (state.picked.event !== undefined ? state : { picked: { ...state.picked, event }, keptPicked: { ...state.keptPicked, event } }));
    },
    /** `work` and `picked` are what was sent: a change made meanwhile is still unsaved. */
    saved(from: Source, sent: Work, sentPicked: Picked) { store.setState({ source: from, kept: sent, keptPicked: sentPicked }); },
    unsaved() {
      const { work: now, kept, picked: chosen, keptPicked } = store.getState();
      return now !== kept || (["event", "sponsor", "date"] as const).some(key => chosen[key] !== keptPicked[key]);
    },
  };
}
