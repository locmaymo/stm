/** The data the last replace took out of use, checked before it is offered back. */
import type { KeptData } from '../../../packages/contracts/src/index.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Validate one `KeptData` record before showing anything from it. */
export function parseKeptData(value: unknown): KeptData | null {
  if (!isRecord(value)) return null;
  if (typeof value.profileId !== 'string' || value.profileId.length === 0) return null;
  if (typeof value.keptAt !== 'string' || value.keptAt.length === 0) return null;
  if (typeof value.fileCount !== 'number' || !Number.isFinite(value.fileCount) || value.fileCount < 0) return null;
  if (typeof value.sizeBytes !== 'number' || !Number.isFinite(value.sizeBytes) || value.sizeBytes < 0) return null;
  if (typeof value.undone !== 'boolean') return null;
  return {
    profileId: value.profileId,
    keptAt: value.keptAt,
    fileCount: value.fileCount,
    sizeBytes: value.sizeBytes,
    undone: value.undone,
    ...(typeof value.changedSince === 'boolean' ? { changedSince: value.changedSince } : {}),
  };
}

/** Extract `kept` from `GET /api/v1/backups/kept`; malformed payloads read as null. */
export function parseKeptResponse(payload: unknown): KeptData | null {
  return isRecord(payload) ? parseKeptData(payload.kept) : null;
}
