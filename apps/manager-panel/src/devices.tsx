import { useId, type ReactElement } from 'react';
import { ArrowRight, ChevronDown, MonitorSmartphone, TriangleAlert } from 'lucide-react';
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Checkbox, cn,
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Label, RadioGroup, RadioGroupItem,
} from '../../../packages/ui/src/index.js';
import {
  formatBytes, machineName, translateStep,
  type BackupManifest, type DeviceRelation, type DevicesStatus, type OtherDevice,
  type RestoreCapacity, type RestoreJunk, type RestoreMode, type RestorePreview,
} from '../../../packages/contracts/src/index.js';
import { formatRelativeTime } from './backup-health.js';
import type { Translate } from './i18n.js';
import type { LocaleCode } from './preferences.js';

/** Answer from `POST /api/v1/devices/:id/preview`: a restore preview plus device info. */
export interface DeviceTakePreview extends RestorePreview {
  readonly device: OtherDevice;
  readonly hereVersion: string | null;
}

export interface DeviceTakeChoice {
  readonly mode: RestoreMode;
  readonly trim: boolean;
  readonly force: boolean;
}

export interface AheadDeviceView {
  readonly device: OtherDevice;
  readonly relation: 'newer' | 'both';
  readonly name: string;
  readonly title: string;
  readonly subtitle: string;
  readonly takeLabel: string;
  readonly laterLabel: string;
}

export interface DeviceRowView {
  readonly device: OtherDevice;
  readonly id: string;
  readonly name: string;
  readonly lastSent: string;
  readonly chats: string | null;
  readonly meta: string;
  readonly relation: DeviceRelation;
  readonly statusLabel: string;
  readonly canTake: boolean;
  readonly takeLabel: string;
}

export interface DeviceTakeDialogView {
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly defaultMode: RestoreMode;
  readonly replaceLabel: string;
  readonly mergeLabel: string;
  readonly mergeHint: string;
  readonly versionWarning: string | null;
  readonly safety: string;
  readonly submitLabel: string;
}

export interface DisconnectView {
  readonly description: string;
  readonly allowDeleteBackups: boolean;
}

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

/** Short label for how another machine's data compares to this machine's. */
export function selectDeviceRelationLabel(relation: DeviceRelation, t: Translate): string {
  switch (relation) {
    case 'same': return t('console.deviceRelationSame');
    case 'older': return t('console.deviceRelationOlder');
    case 'newer': return t('console.deviceRelationNewer');
    case 'both': return t('console.deviceRelationBoth');
  }
}

/**
 * View model for the overview banner when another machine is ahead.
 * Hidden while a job is running or while the full-machine restore card is up.
 */
export function selectAheadDeviceView(
  devices: DevicesStatus | null,
  options: {
    readonly t: Translate;
    readonly locale: LocaleCode;
    readonly hereChats?: number | null;
    readonly jobRunning: boolean;
    readonly restoreEverythingVisible: boolean;
    readonly now?: number;
  },
): AheadDeviceView | null {
  if (options.jobRunning || options.restoreEverythingVisible) return null;
  const ahead = devices?.ahead ?? null;
  if (!ahead) return null;
  const { t, locale, hereChats, now } = options;
  const name = machineName(ahead.label);
  const takeLabel = t('console.deviceTake');
  const laterLabel = t('console.deviceLater');
  if (ahead.relation === 'both') {
    return {
      device: ahead,
      relation: 'both',
      name,
      title: t('console.deviceAheadBothTitle', { name }),
      subtitle: t('console.deviceAheadBothBody'),
      takeLabel,
      laterLabel,
    };
  }
  const when = formatRelativeTime(ahead.at, locale, now);
  const extraChats = ahead.contents !== undefined
    && typeof hereChats === 'number'
    && ahead.contents.chats > hereChats
    ? ahead.contents.chats - hereChats
    : 0;
  const subtitle = extraChats > 0
    ? `${when} \u00b7 ${t('console.deviceMoreChats', { count: extraChats })}`
    : when;
  return {
    device: ahead,
    relation: 'newer',
    name,
    title: t('console.deviceAheadNewerTitle', { name }),
    subtitle,
    takeLabel,
    laterLabel,
  };
}

/** View model for one row in the "Your other machines" list on the Data page. */
export function selectDeviceRowView(
  device: OtherDevice,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly now?: number },
): DeviceRowView {
  const { t, locale, now } = options;
  const lastSent = t('console.deviceLastSent', { when: formatRelativeTime(device.at, locale, now) });
  const chats = device.contents !== undefined
    ? t('console.backupContentsChats', { count: device.contents.chats })
    : null;
  return {
    device,
    id: device.id,
    name: machineName(device.label),
    lastSent,
    chats,
    meta: chats ? `${lastSent} \u00b7 ${chats}` : lastSent,
    relation: device.relation,
    statusLabel: selectDeviceRelationLabel(device.relation, t),
    canTake: device.relation !== 'same',
    takeLabel: t('console.deviceTake'),
  };
}

/** View model for the "Bring data from {name}" confirmation dialog. */
export function selectDeviceTakeDialogView(
  preview: DeviceTakePreview,
  options: { readonly t: Translate; readonly locale: LocaleCode; readonly saving: boolean; readonly now?: number },
): DeviceTakeDialogView {
  const { t, locale, saving, now } = options;
  const { device, hereVersion } = preview;
  const name = machineName(device.label);
  const when = formatRelativeTime(device.at, locale, now);
  const summary = device.contents
    ? [
      t('console.backupContentsChats', { count: device.contents.chats }),
      t('console.backupContentsCharacters', { count: device.contents.characters }),
      when,
    ].join(' \u00b7 ')
    : `${t('console.restoreCounts', { files: preview.fileCount, size: formatBytes(preview.totalBytes) })} \u00b7 ${when}`;
  const versionWarning = isVersionNewer(device.sillyTavernVersion, hereVersion) && device.sillyTavernVersion
    ? t('console.deviceNewerVersion', { name, version: device.sillyTavernVersion })
    : null;
  return {
    name,
    title: t('console.deviceTakeTitle', { name }),
    summary,
    defaultMode: defaultTakeMode(device.relation),
    replaceLabel: t('console.deviceTakeReplace', { name }),
    mergeLabel: t('console.deviceTakeMerge'),
    mergeHint: t('console.deviceTakeMergeHint', { name }),
    versionWarning,
    safety: saving ? t('console.restoreSafetySaver') : t('console.deviceTakeSafety'),
    submitLabel: t('console.deviceTake'),
  };
}

/**
 * Label for which machine owns a cloud recovery point.
 * Returns "This machine" for this manager's own profiles, the other machine's
 * name when its profileId matches `devices.others`, or null when unknown.
 */
export function snapshotDeviceLabel(
  profileId: string,
  options: {
    readonly t: Translate;
    readonly ownProfileIds: readonly string[];
    readonly devices: DevicesStatus | null;
  },
): string | null {
  if (options.ownProfileIds.includes(profileId)) return options.t('console.deviceThisMachine');
  const other = options.devices?.others.find((device) => device.profileId === profileId);
  return other ? machineName(other.label) : null;
}

/** Copy and delete-backups availability for the cloud disconnect dialog. */
export function selectDisconnectView(
  provider: 'google' | 'cloudflare',
  devices: DevicesStatus | null,
  t: Translate,
): DisconnectView {
  const names = (devices?.others ?? []).map((device) => machineName(device.label)).filter((label) => label.length > 0);
  if (names.length > 0) {
    const joined = names.join(', ');
    return {
      description: t(provider === 'google' ? 'console.gdDisconnectBodyOthers' : 'console.cfDisconnectBodyOthers', { names: joined }),
      allowDeleteBackups: false,
    };
  }
  return {
    description: t(provider === 'google' ? 'console.gdDisconnectBody' : 'console.cfDisconnectBody'),
    allowDeleteBackups: provider === 'google',
  };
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

export interface RestorePreviewDetailsProps {
  readonly t: Translate;
  readonly catalog: Record<string, unknown>;
  readonly preview: RestorePreview;
  readonly mode: RestoreMode;
  readonly anyway: boolean;
  readonly onAnywayChange: (anyway: boolean) => void;
  readonly trim: boolean;
  readonly onTrimChange: (trim: boolean) => void;
  readonly discard?: { readonly checked: boolean; readonly onChange: (checked: boolean) => void; readonly sizeBytes: number } | null;
}

/**
 * Shared loss warning, archive warnings, saver-mode capacity, and junk options
 * used by both RestoreDialog and DeviceTakeDialog so they speak the same way.
 */
export function RestorePreviewDetails({
  t,
  catalog,
  preview,
  mode,
  anyway,
  onAnywayChange,
  trim,
  onTrimChange,
  discard = null,
}: RestorePreviewDetailsProps): ReactElement {
  const anywayId = useId();
  const trimId = useId();
  const discardId = useId();
  const { capacity, blockedBySize, unrecognized, junk, junkNeeded, junkOffered } = restorePreviewLimits(preview, mode, trim);
  const losses = mode === 'replace' && preview.losses && preview.losses.files > 0 ? preview.losses : null;
  return <>
    {losses
      ? <Alert>
        <TriangleAlert />
        <AlertDescription className="grid gap-2">
          <span>{t('console.restoreLosses', { files: losses.files, size: formatBytes(losses.bytes) })}</span>
          {losses.extensions.length > 0 ? <>
            <span>{t('console.restoreLostExtensions')}</span>
            <span className="flex flex-wrap gap-1.5">{losses.extensions.map((extension) => <Badge key={extension} variant="outline" className="font-mono">{extension}</Badge>)}</span>
          </> : null}
          <span>{t('console.restoreLossesKeep')}</span>
        </AlertDescription>
      </Alert>
      : null}
    {preview.warnings.length > 0
      ? <Alert variant={unrecognized ? 'destructive' : 'default'}>
        <AlertDescription className="grid gap-2">
          <span>{preview.warnings.map((warning) => translateStep(warning.message, catalog, warning.code, warning.params)).join(' ')}</span>
          {unrecognized ? <>
            <span>{t('console.restoreUnknownBody')}</span>
            <Label htmlFor={anywayId} className="flex items-start gap-2 font-normal">
              <Checkbox id={anywayId} checked={anyway} onCheckedChange={(checked) => onAnywayChange(checked === true)} className="mt-0.5" />
              <span>{t('console.restoreUnknownAnyway')}</span>
            </Label>
          </> : null}
        </AlertDescription>
      </Alert>
      : null}
    {capacity && !capacity.fitsTrimmed
      ? <Alert variant="destructive"><AlertDescription>{t('console.restoreTooLarge', { needed: formatBytes(capacity.trimmedNeededBytes), available: formatBytes(capacity.availableBytes) })}</AlertDescription></Alert>
      : capacity && junkNeeded
        ? <Alert variant="destructive"><AlertDescription>{t('console.restoreJunkNeeded', { needed: formatBytes(capacity.neededBytes), available: formatBytes(capacity.availableBytes) })}</AlertDescription></Alert>
        : null}
    {junkOffered || discard
      ? <details className="group rounded-lg border" open={junkNeeded || undefined}>
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm font-medium select-none [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-4 -rotate-90 text-muted-foreground transition-transform group-open:rotate-0" aria-hidden="true" />
          {t('console.restoreAdvanced')}
        </summary>
        <div className="grid gap-3 border-t px-3 py-3">
          {junkOffered && junk
            ? <Label htmlFor={trimId} className="flex items-start gap-2 font-normal">
              <Checkbox id={trimId} checked={trim} onCheckedChange={(checked) => onTrimChange(checked === true)} className="mt-0.5" />
              <span className="grid gap-0.5">
                <span>{t('console.restoreTrim', { size: formatBytes(junk.bytes) })}</span>
                <span className="text-xs text-muted-foreground">{t('console.restoreJunkOptional')}</span>
              </span>
            </Label>
            : null}
          {discard
            ? <Label htmlFor={discardId} className="flex items-start gap-2 font-normal">
              <Checkbox id={discardId} checked={discard.checked} onCheckedChange={(checked) => discard.onChange(checked === true)} className="mt-0.5" />
              <span className="grid gap-0.5">
                <span>{t('console.restoreDiscardUpload', { size: formatBytes(discard.sizeBytes) })}</span>
                <span className="text-xs text-muted-foreground">{t('console.restoreDiscardUploadHint')}</span>
              </span>
            </Label>
            : null}
        </div>
      </details>
      : null}
    {capacity && !blockedBySize && (trim ? capacity.trimmedNeededBytes : capacity.neededBytes) > 0
      ? <p className="text-xs text-muted-foreground">{t('console.restoreRoom', { needed: formatBytes(trim ? capacity.trimmedNeededBytes : capacity.neededBytes), available: formatBytes(capacity.availableBytes) })}</p>
      : null}
  </>;
}

export interface AheadDeviceCardProps {
  readonly view: AheadDeviceView | null;
  readonly taking?: boolean;
  readonly deferring?: boolean;
  readonly onTake: (device: OtherDevice) => void;
  readonly onLater: (device: OtherDevice) => void;
}

/** Overview card telling the user that another machine has newer data. */
export function AheadDeviceCard({
  view,
  taking = false,
  deferring = false,
  onTake,
  onLater,
}: AheadDeviceCardProps): ReactElement | null {
  if (!view) return null;
  const busy = taking || deferring;
  return (
    <div className="mb-(--section-gap)" data-slot="ahead-device">
      <Alert variant={view.relation === 'both' ? 'attention' : 'default'}>
        <MonitorSmartphone />
        <AlertTitle>{view.title}</AlertTitle>
        <AlertDescription className="grid gap-2">
          <span>{view.subtitle}</span>
          <span className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} loading={taking} onClick={() => onTake(view.device)}>
              {view.takeLabel}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} loading={deferring} onClick={() => onLater(view.device)}>
              {view.laterLabel}
            </Button>
          </span>
        </AlertDescription>
      </Alert>
    </div>
  );
}

export interface DeviceTakeDialogProps {
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly catalog: Record<string, unknown>;
  readonly preview: DeviceTakePreview | null;
  readonly saving: boolean;
  readonly mode: RestoreMode;
  readonly onModeChange: (mode: RestoreMode) => void;
  readonly anyway: boolean;
  readonly onAnywayChange: (anyway: boolean) => void;
  readonly trim: boolean;
  readonly onTrimChange: (trim: boolean) => void;
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<void>;
}

/** Confirmation dialog opened when pressing "Bring over" on another machine. */
export function DeviceTakeDialog({
  t,
  locale,
  catalog,
  preview,
  saving,
  mode,
  onModeChange,
  anyway,
  onAnywayChange,
  trim,
  onTrimChange,
  busy = false,
  onClose,
  onConfirm,
}: DeviceTakeDialogProps): ReactElement | null {
  const group = useId();
  if (!preview) return null;
  const view = selectDeviceTakeDialogView(preview, { t, locale, saving });
  const { blockedBySize, unrecognized, trimmed } = restorePreviewLimits(preview, mode, trim);
  const options: Array<{ value: RestoreMode; label: string; hint: string | null; recommended: boolean }> = [
    { value: 'replace', label: view.replaceLabel, hint: null, recommended: view.defaultMode === 'replace' },
    { value: 'merge', label: view.mergeLabel, hint: view.mergeHint, recommended: view.defaultMode === 'merge' },
  ];

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{view.title}</DialogTitle>
          <DialogDescription>
            {trimmed
              ? <span className="flex flex-wrap items-center gap-x-1.5">
                <span>{view.summary}</span>
                <span aria-hidden="true">·</span>
                <span className="line-through">{t('console.restoreCounts', { files: preview.fileCount, size: formatBytes(preview.totalBytes) })}</span>
                <ArrowRight className="size-3.5" aria-hidden />
                <span className="font-medium text-foreground">{t('console.restoreCounts', { files: preview.fileCount - trimmed.files, size: formatBytes(preview.totalBytes - trimmed.bytes) })}</span>
              </span>
              : view.summary}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="grid gap-4">
          {view.versionWarning
            ? <Alert variant="attention">
              <TriangleAlert />
              <AlertDescription>{view.versionWarning}</AlertDescription>
            </Alert>
            : null}
          <RadioGroup value={mode} onValueChange={(value) => onModeChange(value as RestoreMode)} aria-label={t('console.restoreChoose')}>
            {options.map((option) => (
              <div key={option.value} className="flex items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5">
                <RadioGroupItem id={`${group}-${option.value}`} value={option.value} className="mt-0.5" />
                <div className="grid gap-1">
                  <Label htmlFor={`${group}-${option.value}`} className="flex flex-wrap items-center gap-2 font-medium">
                    {option.label}
                    {option.recommended
                      ? <Badge variant="secondary" className="bg-(--success-background) text-(--success)">{t('console.restoreRecommended')}</Badge>
                      : null}
                  </Label>
                  {option.hint ? <p className="text-xs text-muted-foreground">{option.hint}</p> : null}
                </div>
              </div>
            ))}
          </RadioGroup>
          <RestorePreviewDetails
            t={t}
            catalog={catalog}
            preview={preview}
            mode={mode}
            anyway={anyway}
            onAnywayChange={onAnywayChange}
            trim={trim}
            onTrimChange={onTrimChange}
          />
          <p className="text-xs text-muted-foreground">{view.safety}</p>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
          <Button disabled={(unrecognized && !anyway) || blockedBySize || busy} loading={busy} onClick={() => void onConfirm()}>
            {view.submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function relationBadgeClass(relation: DeviceRelation): string {
  if (relation === 'newer') return 'bg-(--success-background) text-(--success) border-transparent';
  if (relation === 'both') return 'bg-(--attention-background) text-(--attention) border-transparent';
  return '';
}

export interface OtherDevicesSectionProps {
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly devices: DevicesStatus | null;
  readonly disabled?: boolean;
  readonly loadingDeviceId?: string | null;
  readonly onTake: (device: OtherDevice) => void;
}

/** Section inside the Cloud backup card listing the user's other machines. */
export function OtherDevicesSection({
  t,
  locale,
  devices,
  disabled = false,
  loadingDeviceId = null,
  onTake,
}: OtherDevicesSectionProps): ReactElement {
  const rows = (devices?.others ?? []).map((device) => selectDeviceRowView(device, { t, locale }));
  return (
    <div className="grid gap-2 border-t py-3" data-slot="other-devices">
      <span className="text-sm font-medium">{t('console.devicesTitle')}</span>
      {rows.length === 0
        ? <p className="text-xs text-muted-foreground">{t('console.devicesEmpty')}</p>
        : <div className="grid gap-2">
          {rows.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border bg-muted/40 px-3 py-2.5"
            >
              <div className="flex min-w-0 flex-1 basis-52 items-start gap-2.5">
                <MonitorSmartphone aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="grid min-w-0 gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium break-all">{row.name}</span>
                    <Badge
                      variant={row.relation === 'same' ? 'secondary' : 'outline'}
                      className={cn('text-[11px] font-normal', relationBadgeClass(row.relation))}
                    >
                      {row.statusLabel}
                    </Badge>
                  </span>
                  <span className="text-xs text-muted-foreground">{row.meta}</span>
                </div>
              </div>
              <Button
                type="button"
                size="sm"
                variant={row.relation === 'newer' || row.relation === 'both' ? 'default' : 'outline'}
                disabled={disabled || !row.canTake}
                loading={loadingDeviceId === row.id}
                onClick={() => onTake(row.device)}
              >
                {row.takeLabel}
              </Button>
            </div>
          ))}
        </div>}
    </div>
  );
}
