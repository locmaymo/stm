/**
 * Which SillyTavern runs: the one in use, a newer one, and any other on request.
 * STM's own version is not here; that is a different program.
 */
import { useCallback, useMemo, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { Installation, Job, VersionOption, VersionSelector } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { formatVersionTag, readyInstallation } from './home-model.js';
import { Button, Sheet, useTalk } from './kit.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { Badge, Choice, Done, Group, Line } from './parts.js';

/** Maximum versions shown before "Show more" expands the full list. */
export const MAX_INITIAL_VERSIONS = 5;

/**
 * Remember the last install job started from this tab so HomeScreen can
 * report an automatic rollback (`install.wentBack`) even if the switch was
 * started from SettingsScreen.
 */
let lastStartedInstallJobId: string | null = null;

export function rememberInstallJob(jobId: string | null): void {
  if (jobId) lastStartedInstallJobId = jobId;
}

export function peekRememberedInstallJob(): string | null {
  return lastStartedInstallJobId;
}

export function clearRememberedInstallJob(jobId?: string): void {
  if (jobId === undefined || lastStartedInstallJobId === jobId) lastStartedInstallJobId = null;
}

export interface VersionChoice {
  readonly selector: VersionSelector;
  readonly ref: string;
  readonly label: string;
  readonly note: string;
  readonly isCurrent: boolean;
  readonly isLatest: boolean;
  /** One of SillyTavern's own branches, which moves; the rest stay what they are. */
  readonly branch: 'release' | 'staging' | null;
  readonly publishedAt: string | null;
}

export interface VersionChoiceList {
  readonly all: readonly VersionChoice[];
  readonly initial: readonly VersionChoice[];
  readonly hasMore: boolean;
  readonly defaultSelector: VersionSelector | null;
}

function optionLabel(option: VersionOption, t: Translate): string {
  if (option.selector === 'latest') {
    const clean = formatVersionTag(option.tag ?? option.ref);
    return clean && clean !== 'latest' ? clean : t('version.latest');
  }
  if (option.selector === 'release') return t('version.releaseBranch');
  if (option.selector === 'staging') return t('version.stagingBranch');
  return formatVersionTag(option.tag ?? option.ref);
}

function matchesInstalled(option: VersionOption, installed: Installation | null): boolean {
  if (!installed || installed.status !== 'ready') return false;
  if (installed.selector === 'staging' || installed.selector === 'release') {
    return option.selector === installed.selector;
  }
  if (option.selector === 'staging' || option.selector === 'release') return false;
  return option.ref === installed.resolvedRef;
}

/**
 * Build the deduplicated version list for VersionSheet:
 * latest first, then recent releases, with branches last. The collapsed view
 * holds at most 5 entries and always includes both latest and the version in use.
 */
export function selectVersionChoices(
  versions: readonly VersionOption[],
  installed: Installation | null,
  t: Translate,
): VersionChoiceList {
  const latestOption = versions.find((option) => option.selector === 'latest')
    ?? versions.find((option) => option.channel === 'release' && option.selector !== 'release')
    ?? null;
  const latestRef = latestOption?.ref ?? null;

  const seenRefs = new Set<string>();
  const releases: VersionChoice[] = [];
  const branches: VersionChoice[] = [];

  const pushOption = (option: VersionOption, isLatest: boolean) => {
    const isBranch = option.selector === 'release' || option.selector === 'staging';
    const dedupeKey = isBranch ? `branch:${option.selector}` : `ref:${option.ref}`;
    if (seenRefs.has(dedupeKey)) return;
    seenRefs.add(dedupeKey);

    const isCurrent = matchesInstalled(option, installed);
    const baseNote = isLatest
      ? t('version.latest')
      : option.channel === 'staging'
        ? t('version.testing')
        : t('version.stable');
    const note = isCurrent ? t('version.noteWithCurrent', { note: baseNote }) : baseNote;
    const choice: VersionChoice = {
      selector: option.selector,
      ref: option.ref,
      label: optionLabel(option, t),
      note,
      isCurrent,
      isLatest,
      branch: isBranch ? option.selector as 'release' | 'staging' : null,
      publishedAt: option.publishedAt,
    };
    if (isBranch) branches.push(choice);
    else releases.push(choice);
  };

  if (latestOption) pushOption(latestOption, true);
  for (const option of versions) {
    if (option === latestOption) continue;
    // Skip a pinned tag whose ref is already represented by the `latest` entry.
    if (latestRef && option.selector !== 'release' && option.selector !== 'staging' && option.ref === latestRef) continue;
    pushOption(option, false);
  }

  const all = [...releases, ...branches];

  // If the installed version is not in the server's catalogue, keep it visible.
  if (installed?.status === 'ready' && !all.some((item) => item.isCurrent)) {
    const rawRef = installed.resolvedRef || installed.selector;
    const currentChoice: VersionChoice = {
      selector: rawRef as VersionSelector,
      ref: rawRef,
      label: formatVersionTag(rawRef),
      note: t('version.noteWithCurrent', { note: t('version.stable') }),
      isCurrent: true,
      isLatest: false,
      branch: null,
      publishedAt: null,
    };
    // Insert right after latest so it stays near the top.
    all.splice(all.length > 0 && all[0]?.isLatest ? 1 : 0, 0, currentChoice);
  }

  let initial = all.slice(0, MAX_INITIAL_VERSIONS);
  const currentIndex = all.findIndex((item) => item.isCurrent);
  if (currentIndex >= MAX_INITIAL_VERSIONS) {
    const currentItem = all[currentIndex]!;
    const head = all[0]?.isLatest ? [all[0], currentItem, ...all.slice(1, MAX_INITIAL_VERSIONS - 1)] : [currentItem, ...all.slice(0, MAX_INITIAL_VERSIONS - 1)];
    initial = head.slice(0, MAX_INITIAL_VERSIONS);
  }

  const latest = all.find((item) => item.isLatest);
  const current = all.find((item) => item.isCurrent);
  const defaultSelector = latest && !latest.isCurrent
    ? latest.selector
    : current?.selector ?? all[0]?.selector ?? null;

  return {
    all,
    initial,
    hasMore: all.length > initial.length,
    defaultSelector,
  };
}

/** Install a version, or move to it. Resolves once the manager has taken the work on. */
export function useInstall(): (selector: VersionSelector) => Promise<void> {
  const { call, refresh, t } = useManager();
  return useCallback(async (selector: VersionSelector) => {
    const payload = await call<{ installationId?: string; job?: Job }>('POST', '/api/v1/installations', { version: selector });
    if (!payload?.installationId) {
      throw new Refusal(t('kit.failed'), 'invalid_response', 500, payload);
    }
    rememberInstallJob(payload.job?.id ?? null);
    refresh('installations');
  }, [call, refresh, t]);
}

export type Channel = 'release' | 'staging';

export interface VersionSheetView {
  readonly current: VersionChoice | null;
  /** The one version worth a card of its own: newer than what is in use. */
  readonly featured: VersionChoice | null;
  readonly others: readonly VersionChoice[];
}

/**
 * The same versions, sorted for a reader who has chosen how new they want it.
 *
 * On Release, Staging is not offered at all; on Staging, it comes first and
 * everything released is still there to go back to.
 */
export function selectVersionSheet(list: VersionChoiceList, channel: Channel): VersionSheetView {
  const current = list.all.find((item) => item.isCurrent) ?? null;
  const staging = list.all.find((item) => item.branch === 'staging') ?? null;
  const latest = list.all.find((item) => item.isLatest) ?? null;
  const wanted = channel === 'staging' ? staging : latest;
  const featured = wanted && !wanted.isCurrent ? wanted : null;
  const others = list.all.filter((item) => item !== featured && (channel === 'staging' || item.branch !== 'staging' || item.isCurrent));
  return { current, featured, others };
}

/** What was in use before this one, for going back in one press. */
export function previousVersion(installations: readonly Installation[], activeId: string | null): string | null {
  const active = installations.find((item) => item.id === activeId);
  if (!active) return null;
  if (active.replacedRef) return active.replacedRef;
  // Installed by an STM that did not write it down yet.
  const before = installations
    .filter((item) => item.id !== activeId && item.status === 'ready' && item.resolvedRef !== active.resolvedRef)
    .sort((left, right) => (right.activatedAt ?? '').localeCompare(left.activatedAt ?? ''))[0];
  return before?.resolvedRef ?? null;
}

function releasedOn(iso: string | null, locale: LocaleCode): string | null {
  const at = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(at) ? null : new Date(at).toLocaleDateString(locale === 'vi' ? 'vi-VN' : 'en-GB', { day: 'numeric', month: 'numeric', year: 'numeric' });
}

export function VersionSheet({ onClose }: { onClose: () => void }) {
  const { t, preferences, status } = useManager();
  const { say } = useTalk();
  const versions = useResource('versions');
  const installations = useResource('installations');
  const install = useInstall();
  const [busy, act] = useAct();
  const [expanded, setExpanded] = useState(false);
  const [picked, setPicked] = useState<Channel | null>(null);

  const installed = useMemo(() => readyInstallation(installations), [installations]);
  const list = useMemo(() => (versions ? selectVersionChoices(versions.versions, installed, t) : null), [versions, installed, t]);
  const channel = picked ?? (installed?.selector === 'staging' ? 'staging' : 'release');
  const view = list ? selectVersionSheet(list, channel) : null;
  const previous = previousVersion(installations?.installations ?? [], installations?.activeInstallationId ?? null);
  const working = busy || Boolean(status?.install);

  const use = (selector: VersionSelector, label: string): void => act(async () => {
    await install(selector);
    say(t('version.preparingOne', { version: label }));
    onClose();
  });

  if (!view) return <Sheet t={t} title={t('version.title')} onClose={onClose}>{null}</Sheet>;
  const { current, featured, others } = view;
  const shown = expanded ? others : others.slice(0, MAX_INITIAL_VERSIONS);
  return <Sheet t={t} title={t('version.title')} onClose={onClose}>
    <div className="card rows">
      <Line
        icon="sillytavern"
        title={current ? t('version.usingOne', { version: current.label }) : t('version.none')}
        {...(status?.install ? { note: t('version.preparing') } : {})}
        // A branch moves under its name, so being on it is not being up to date.
        {...(current?.branch ? { end: <Button size="small" disabled={working} onClick={() => use(current.selector, current.label)}>{t('homeview.update')}</Button> } : current?.isLatest ? { value: t('version.latest') } : {})}
      />
    </div>

    {featured ? <section className="card set-ver-card" aria-label={featured.label}>
      <div className="line">
        <Badge icon="sillytavern" />
        <b className="grow">{featured.label}</b>
        <span className="tag tag-go">{featured.branch ? t('version.testing') : t('version.newOne')}</span>
      </div>
      <Button tone="go" full disabled={working} onClick={() => use(featured.selector, featured.label)}>{t('version.updateTo', { version: featured.label })}</Button>
    </section> : null}

    <Choice<Channel>
      label={t('version.channel')}
      value={channel}
      options={[{ id: 'release', label: 'Release' }, { id: 'staging', label: 'Staging' }]}
      onPick={setPicked}
    />

    <Group title={t('version.others')}>
      {previous && !featuredIs(featured, previous) ? <Line icon={RotateCcw} title={t('version.goBack', { version: formatVersionTag(previous) })} end={<Button size="small" disabled={working} onClick={() => use(previous as VersionSelector, formatVersionTag(previous))}>{t('version.goBackAct')}</Button>} /> : null}
      {shown.map((item) => {
        const day = releasedOn(item.publishedAt, preferences.locale);
        return <Line
          key={item.selector}
          title={item.label}
          {...(day ? { note: day } : {})}
          end={item.isCurrent ? <Done>{t('version.inUse')}</Done> : <Button size="small" disabled={working} onClick={() => use(item.selector, item.label)}>{t('version.useThis')}</Button>}
        />;
      })}
    </Group>
    {others.length > shown.length ? <Button tone="text" full onClick={() => setExpanded(true)}>{t('version.showMore')}</Button> : null}
  </Sheet>;
}

function featuredIs(featured: VersionChoice | null, ref: string): boolean {
  return featured !== null && featured.ref === ref;
}
