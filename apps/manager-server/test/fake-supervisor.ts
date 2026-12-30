import type { ProcessSupervisor } from '../src/supervisor.js';

interface Fake {
  readonly getState: () => unknown;
  readonly start: () => Promise<unknown>;
  readonly stop: (reason: never) => Promise<unknown>;
}

/** A stand-in supervisor with `pause` made out of its own `stop` and `start`. */
export function withPause<T extends Fake>(fake: T): ProcessSupervisor {
  return {
    ...fake,
    pause: async (reason: string) => {
      const { status } = fake.getState() as { status: string };
      const wasOn = status === 'running' || status === 'starting';
      await fake.stop(reason as never);
      let held = true;
      return {
        resume: async (options: { evenAfterCrash?: boolean; stayOff?: boolean } = {}) => {
          const due = held && !options.stayOff && (wasOn || options.evenAfterCrash === true);
          held = false;
          return due ? fake.start() : fake.getState();
        },
      };
    },
  } as unknown as ProcessSupervisor;
}
