/** How another device's data compares with this one's, in words. */
import {
  machineName, type BackupManifest, type DeviceRelation, type DevicesStatus, type OtherDevice,
  type RestoreCapacity, type RestoreJunk, type RestoreMode, type RestorePreview,
} from '../../../packages/contracts/src/index.js';

export interface RestorePreviewLimits {
  readonly capacity: RestoreCapacity | null;
  readonly blockedBySize: boolean;
  readonly unrecognized: boolean;
  readonly junk: RestoreJunk | null;
  readonly trimmed: RestoreJunk | null;
  readonly junkNeeded: boolean;
  readonly junkOffered: boolean;
}

/** Parse dot-separated leading integers from a version tag (e.g. `v1.14.2` -> `[1, 14, 2]`). */
function parseNumericVersion(version: string | null | undefined): number[] | null {
  if (!version) return null;
  const match = /^v?(\d+(?:\.\d+)*)(?:[-+].*)?$/iu.exec(version.trim());
  if (!match?.[1]) return null;
  const parts = match[1].split('.').map((part) => Number.parseInt(part, 10));
  return parts.every((part) => Number.isFinite(part)) ? parts : null;
}

/**
 * True only when both versions are numeric release tags and the remote one is
 * strictly newer. Branches or hashes return false rather than guessing.
 */
export function isVersionNewer(
  remoteVersion: string | null | undefined,
  hereVersion: string | null | undefined,
): boolean {
  const remote = parseNumericVersion(remoteVersion);
  const here = parseNumericVersion(hereVersion);
  if (!remote || !here) return false;
  const length = Math.max(remote.length, here.length);
  for (let index = 0; index < length; index += 1) {
    const left = remote[index] ?? 0;
    const right = here[index] ?? 0;
    if (left !== right) return left > right;
  }
  return false;
}

/** Default restore mode when taking data from another machine. */
export function defaultTakeMode(relation: DeviceRelation): RestoreMode {
  return relation === 'both' ? 'merge' : 'replace';
}

/** Chat count from the newest local backup of the active profile, if known. */
export function latestProfileChats(
  backups: readonly BackupManifest[],
  profileId: string | null,
): number | null {
  if (!profileId) return null;
  let newestAt = Number.NEGATIVE_INFINITY;
  let chats: number | null = null;
  for (const backup of backups) {
    if (backup.profileId !== profileId || !backup.contents) continue;
    const at = Date.parse(backup.createdAt);
    const rank = Number.isNaN(at) ? 0 : at;
    if (rank >= newestAt) {
      newestAt = rank;
      chats = backup.contents.chats;
    }
  }
  return chats;
}

/** Which other device a cloud copy came from, or null when it is not known. */
export function otherDeviceName(profileId: string, devices: DevicesStatus | null): string | null {
  const other = devices?.others.find((device) => device.profileId === profileId);
  return other ? machineName(other.label) : null;
}

/** The other devices saving to the same account, by name. */
export function otherDeviceNames(devices: DevicesStatus | null): string[] {
  return machinesOf(devices).map((device) => machineName(device.label)).filter((name) => name.length > 0);
}

/** Shared size, junk, and recognition checks for restore and device-take dialogs. */
export function restorePreviewLimits(
  preview: RestorePreview,
  mode: RestoreMode,
  trim: boolean,
): RestorePreviewLimits {
  const capacity = preview.capacity?.[mode] ?? null;
  const blockedBySize = capacity !== null && !(trim ? capacity.fitsTrimmed : capacity.fits);
  const unrecognized = preview.recognized === false;
  const junk = capacity ? { files: capacity.junkFiles, bytes: capacity.junkBytes } : preview.junk ?? null;
  const trimmed = trim && junk && junk.files > 0 ? junk : null;
  const junkNeeded = capacity !== null && capacity.fitsTrimmed && !capacity.fits;
  const junkOffered = !(capacity && !capacity.fitsTrimmed) && junk !== null && junk.bytes > 0;
  return { capacity, blockedBySize, unrecognized, junk, trimmed, junkNeeded, junkOffered };
}

/**
 * The other machines, each once. One the app was installed on again has left
 * an older card under the same name, and is still one machine to its owner.
 */
export function machinesOf(devices: DevicesStatus | null | undefined): readonly OtherDevice[] {
  const others = devices?.others ?? [];
  return others.filter((device, index) => others.findIndex((other) => other.label === device.label) === index);
}
