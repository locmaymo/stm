import type { DataSummary, Profile } from '../../../packages/contracts/src/index.js';

export const EMPTY_DATA_SUMMARY: DataSummary = { chats: 0, characters: 0, sizeBytes: 0 };

/** Keep a fresh disk walk for a few seconds so back-to-back opens stay cheap. */
export const DEFAULT_DATA_SUMMARY_TTL_MS = 5_000;

export interface DataSummaryCacheOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/**
 * Short-lived cache and in-flight coalescer for active-profile data summaries.
 *
 * Walking a few thousand files on a slow disk takes measurable time; coalescing
 * concurrent callers avoids parallel walks, and invalidation drops any cached
 * or in-flight reading after a restore or profile switch.
 */
export class DataSummaryCache {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private cached: { readonly profileId: string; readonly at: number; readonly summary: DataSummary } | null = null;
  private inFlight: { readonly profileId: string; readonly promise: Promise<DataSummary> } | null = null;
  private generation = 0;

  public constructor(options: DataSummaryCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_DATA_SUMMARY_TTL_MS;
    this.now = options.now ?? Date.now;
  }

  public async get(profile: Profile | null, read: (profile: Profile) => Promise<DataSummary>): Promise<DataSummary> {
    if (!profile) return { ...EMPTY_DATA_SUMMARY };
    const cached = this.cached;
    if (cached && cached.profileId === profile.id && this.now() - cached.at < this.ttlMs) {
      return { ...cached.summary };
    }
    if (this.inFlight && this.inFlight.profileId === profile.id) {
      return { ...(await this.inFlight.promise) };
    }
    const generation = this.generation;
    const promise = read(profile).then((summary) => {
      if (this.generation === generation) {
        this.cached = { profileId: profile.id, at: this.now(), summary };
      }
      return summary;
    });
    const tracked = { profileId: profile.id, promise };
    this.inFlight = tracked;
    try {
      return { ...(await promise) };
    } finally {
      if (this.inFlight === tracked) this.inFlight = null;
    }
  }

  public invalidate(): void {
    this.generation += 1;
    this.cached = null;
    this.inFlight = null;
  }
}
