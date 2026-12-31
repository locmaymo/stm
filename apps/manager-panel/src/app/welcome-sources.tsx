/**
 * Existing-data pickup views and initial SillyTavern version picker for first-run setup.
 */
import { useState } from 'react';
import { ChevronRight, FileArchive } from 'lucide-react';
import {
  machineName,
  type DevicesStatus,
  type OtherDevice,
  type R2Config,
  type R2SnapshotSummary,
  type VersionOption,
  type VersionSelector,
} from '../../../../packages/contracts/src/index.js';
import type { CloudProvider } from '../cloud-connect.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { formatRelativeTime } from '../backup-health.js';
import { machinesOf } from '../devices.js';
import { isCloudLinked } from './data-logic.js';
import { Bar, Button, Icon, Options, Sheet, type Option } from './kit.js';
import { Badge, Done, Group, Line, SignInButton } from './parts.js';
import { selectVersionChoices } from './version.js';

export type WelcomeSourceKind = 'drive' | 'zip' | 'termux' | 'machine';

export interface WelcomeSourceOption {
  readonly id: WelcomeSourceKind;
  readonly onPick: () => void;
}

/** Build the ordered list of existing-data sources available on this machine. */
export function buildHaveDataOptions(options: {
  readonly hasGoogle: boolean;
  readonly hasTermux: boolean;
  readonly onDrive: () => void;
  readonly onZip: () => void;
  readonly onTermux: () => void;
  readonly onMachine: () => void;
}): readonly WelcomeSourceOption[] {
  const items: WelcomeSourceOption[] = [];
  if (options.hasGoogle) items.push({ id: 'drive', onPick: options.onDrive });
  items.push({ id: 'zip', onPick: options.onZip });
  if (options.hasTermux) items.push({ id: 'termux', onPick: options.onTermux });
  items.push({ id: 'machine', onPick: options.onMachine });
  return items;
}

/** Pick the newest snapshot summary with readable counts, if any exists. */
export function latestSnapshotSummary(
  snapshots: readonly R2SnapshotSummary[],
): R2SnapshotSummary | null {
  let newest: R2SnapshotSummary | null = null;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const snapshot of snapshots) {
    const parsed = Date.parse(snapshot.createdAt);
    const rank = Number.isNaN(parsed) ? 0 : parsed;
    if (rank >= newestAt) {
      newestAt = rank;
      newest = snapshot;
    }
  }
  return newest;
}

/** Choose the display label for the currently selected initial SillyTavern version. */
export function resolveSelectedVersionLabel(
  versions: readonly VersionOption[] | null,
  selector: VersionSelector,
  t: Translate,
): string | null {
  if (!versions || versions.length === 0) return null;
  const list = selectVersionChoices(versions, null, t);
  const picked = list.all.find((item) => item.selector === selector) ?? list.all[0] ?? null;
  return picked?.label ?? null;
}

export function SourcesView({
  t,
  items,
  driveConnected,
  onBack,
}: {
  readonly t: Translate;
  readonly items: readonly WelcomeSourceOption[];
  readonly driveConnected: boolean;
  readonly onBack: () => void;
}) {
  return <>
    <div className="w-head">
      <div className="w-back-row">
        <button type="button" className="btn-icon" aria-label={t('kit.back')} onClick={onBack}>
          <Icon name="back" size={24} />
        </button>
        <h1 className="w-title">{t('welcome.haveTitle')}</h1>
      </div>
    </div>

    <div className="w-sources">
      <Group>
        {items.map((item) => {
          if (item.id === 'drive') {
            return <Line
              key={item.id}
              icon="drive"
              title={t('welcome.haveDrive')}
              end={driveConnected ? <Done>{t('welcome.connected')}</Done> : (
                <span className="w-source-end">
                  <span className="tag tag-go">{t('welcome.fastest')}</span>
                  <ChevronRight className="mu" size={18} aria-hidden="true" />
                </span>
              )}
              onPress={item.onPick}
            />;
          }
          if (item.id === 'zip') {
            return <Line key={item.id} icon={FileArchive} title={t('welcome.haveZip')} onPress={item.onPick} />;
          }
          if (item.id === 'termux') {
            return <Line key={item.id} icon="termux" title={t('welcome.haveTermux')} onPress={item.onPick} />;
          }
          return <Line key={item.id} icon="stm" title={t('welcome.haveMachine')} onPress={item.onPick} />;
        })}
      </Group>
    </div>
  </>;
}

export function SourceDetailView({
  t,
  locale,
  source,
  r2Config,
  snapshots,
  devices,
  waiting,
  busy,
  onBack,
  onConnect,
  onPickZip,
  onPickDevice,
  onStartInstall,
}: {
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly source: 'drive' | 'machine';
  readonly r2Config: R2Config | null;
  readonly snapshots: readonly R2SnapshotSummary[];
  readonly devices: DevicesStatus | null;
  readonly waiting: CloudProvider | null;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onConnect: (provider: CloudProvider) => void;
  readonly onPickZip: () => void;
  readonly onPickDevice: (device: OtherDevice) => void;
  readonly onStartInstall: () => void;
}) {
  const nf = new Intl.NumberFormat(locale === 'vi' ? 'vi-VN' : 'en-GB');
  const driveConnected = r2Config?.mode === 'google' && r2Config.google?.state === 'connected';
  const cloudLinked = r2Config ? isCloudLinked(r2Config) : false;
  const newest = latestSnapshotSummary(snapshots);
  const others = machinesOf(devices);
  // The one a blank machine is given; see `newestForRecovery`.
  const given = others.find((device) => (device.contents?.chats ?? 0) > 0) ?? others[0] ?? null;
  const contents = given?.contents ?? newest?.contents;
  const deviceLine = (device: OtherDevice) => {
    const when = formatRelativeTime(device.at, locale);
    const counts = device.contents
      ? t('welcome.summaryCounts', { chats: nf.format(device.contents.chats), characters: nf.format(device.contents.characters) })
      : null;
    return <Line
      key={device.id}
      icon="stm"
      title={machineName(device.label)}
      note={counts ? `${counts} · ${when}` : when}
      onPress={() => onPickDevice(device)}
    />;
  };

  return <>
    <div className="w-head">
      <div className="w-back-row">
        <button type="button" className="btn-icon" aria-label={t('kit.back')} onClick={onBack}>
          <Icon name="back" size={24} />
        </button>
        <h1 className="w-title">
          {source === 'drive' ? t('welcome.driveSourceTitle') : t('welcome.machineSourceTitle')}
        </h1>
      </div>
    </div>

    {source === 'drive' ? (
      waiting === 'google' ? (
        <section className="card card-pad" role="status">
          <div className="line">
            <Badge icon="drive" />
            <div className="grow">
              <b>{t('welcome.connectingDrive')}</b><br />
              <span className="sm mu">{t('welcome.connectingDriveNote')}</span>
            </div>
          </div>
          <Bar percent={null} />
        </section>
      ) : driveConnected ? <>
        <section className="card card-pad">
          <div className="line">
            <Badge icon="drive" ok />
            <div className="grow">
              <b>{r2Config.google?.email ?? t('welcome.haveDrive')}</b><br />
              <span className="sm mu">{t('welcome.haveDrive')}</span>
            </div>
            <Done>{t('welcome.connected')}</Done>
          </div>
          <div className="well w-preview-meta">
            {contents ? (
              <span className="w-preview-main">
                {t('welcome.summaryCounts', {
                  chats: nf.format(contents.chats),
                  characters: nf.format(contents.characters),
                })}
              </span>
            ) : null}
            {given ? <span className="sm mu">{`${machineName(given.label)} · ${formatRelativeTime(given.at, locale)}`}</span> : null}
          </div>
        </section>
        <div className="w-actions">
          <Button tone="go" size="big" full disabled={busy} onClick={onStartInstall}>
            {t('welcome.useThisData')}
          </Button>
        </div>
        {others.length > 1 ? <Group title={t('welcome.orFrom')}>{others.filter((device) => device !== given).map(deviceLine)}</Group> : null}
      </> : (
        <section className="card card-pad">
          <div className="pair" aria-hidden="true">
            <Badge icon="stm" />
            <i />
            <Badge icon="drive" />
          </div>
          <span className="sm mu center">{t('welcome.drivePermissionNote')}</span>
          <SignInButton brand="google" disabled={waiting !== null} onClick={() => onConnect('google')}>
            {t('welcome.signInGoogle')}
          </SignInButton>
        </section>
      )
    ) : <>
      {others.length > 0 ? (
        <Group title={t('welcome.machineDevicesTitle')}>
          {others.map(deviceLine)}
        </Group>
      ) : null}

      <section className="card card-pad">
        <p className="sm mu">{t('welcome.machineHow')}</p>
        {waiting !== null ? <Bar percent={null} /> : null}
        <div className="w-actions">
          {!cloudLinked && r2Config?.google !== null ? (
            <SignInButton brand="google" disabled={waiting !== null} onClick={() => onConnect('google')}>
              {t('welcome.signInGoogle')}
            </SignInButton>
          ) : null}
          {!cloudLinked && r2Config?.cloudflare !== null ? (
            <SignInButton brand="cloudflare" disabled={waiting !== null} onClick={() => onConnect('cloudflare')}>
              {t('welcome.signInCloudflare')}
            </SignInButton>
          ) : null}
          <Button tone={cloudLinked ? 'go' : 'plain'} size="big" full onClick={onPickZip}>
            {t('welcome.machineChooseZip')}
          </Button>
        </div>
      </section>
    </>}
  </>;
}

/** Pick which SillyTavern version to install before starting the first install. */
export function WelcomeVersionSheet({
  t,
  versions,
  selected,
  onSelect,
  onClose,
}: {
  readonly t: Translate;
  readonly versions: readonly VersionOption[];
  readonly selected: VersionSelector;
  readonly onSelect: (selector: VersionSelector) => void;
  readonly onClose: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const list = selectVersionChoices(versions, null, t);
  const visible = expanded ? list.all : list.initial;

  const options: readonly Option[] = visible.map((item) => ({
    id: item.selector,
    label: item.label,
    note: item.note,
    on: item.selector === selected,
    onPick: () => {
      onSelect(item.selector);
      onClose();
    },
  }));

  return <Sheet t={t} title={t('welcome.versionPickTitle')} onClose={onClose}>
    <Options items={options} />
    {list.hasMore && !expanded ? (
      <Button tone="text" full onClick={() => setExpanded(true)}>{t('version.showMore')}</Button>
    ) : null}
  </Sheet>;
}
