/**
 * Choosing which SillyTavern version runs, and starting the background switch.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Installation, Job, VersionOption, VersionSelector } from '../../../../packages/contracts/src/index.js';
import type { Translate } from '../i18n.js';
import { formatVersionTag, readyInstallation } from './home-model.js';
import { Button, Options, Sheet, type Option } from './kit.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';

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

/** Choosing which SillyTavern runs. */
export function VersionSheet({ onClose }: { onClose: () => void }) {
  const { t, status } = useManager();
  const versions = useResource('versions');
  const installations = useResource('installations');
  const install = useInstall();
  const [busy, act] = useAct();
  const [expanded, setExpanded] = useState(false);

  const installed = useMemo(() => readyInstallation(installations), [installations]);
  const list = useMemo(
    () => (versions ? selectVersionChoices(versions.versions, installed, t) : null),
    [versions, installed, t],
  );
  const [selected, setSelected] = useState<VersionSelector | null>(null);

  useEffect(() => {
    if (!list) return;
    setSelected((current) => (current && list.all.some((item) => item.selector === current) ? current : list.defaultSelector));
  }, [list]);

  const installing = status?.install !== null && status?.install !== undefined;
  const visible = list ? (expanded ? list.all : list.initial) : [];
  const chosen = list?.all.find((item) => item.selector === selected) ?? null;

  const options: readonly Option[] = visible.map((item) => ({
    id: item.selector,
    label: item.label,
    note: item.note,
    on: item.selector === selected,
    disabled: busy || installing,
    onPick: () => setSelected(item.selector),
  }));

  const submit = () => {
    if (!chosen || chosen.isCurrent || installing) return;
    act(async () => {
      await install(chosen.selector);
      onClose();
    });
  };

  return <Sheet t={t} title={t('version.title')} onClose={onClose}>
    {list ? <>
      <Options items={options} />
      {list.hasMore && !expanded ? (
        <Button tone="text" full onClick={() => setExpanded(true)}>{t('version.showMore')}</Button>
      ) : null}
      <Button
        tone="go"
        full
        disabled={busy || installing || !chosen || chosen.isCurrent}
        onClick={submit}
      >
        {installing
          ? t('version.preparing')
          : chosen?.isCurrent
            ? t('version.usingThis')
            : chosen
              ? t('version.switchTo', { version: chosen.label })
              : t('version.usingThis')}
      </Button>
    </> : null}
  </Sheet>;
}
