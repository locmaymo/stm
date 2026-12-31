/**
 * SillyTavern configuration screen: real switches from ConfigSettings grouped
 * into Chat, Extensions, and Other (full width), with search, ProxySheet, and
 * YamlSheet.
 */
import { useEffect, useState } from 'react';
import {
  ArrowDownUp, Eye, FileCode2, Gauge, Globe, History, Layers, Puzzle, RefreshCw, Search, X,
} from 'lucide-react';
import type { ConfigSettingsInput } from '../../../../packages/contracts/src/index.js';
import { changedSettings, offeredConfigSettings } from '../config-settings.js';
import { maskProxy, savedProxy } from '../proxy-address.js';
import { Button, Notice, Switch, useTalk } from './kit.js';
import { useAct, useManager, useResource } from './manager.js';
import { Group, Line, Page, SwitchLine } from './parts.js';
import { configFileName, matchesTuneQuery } from './settings-model.js';
import { ProxySheet, YamlSheet, type ConfigSaveResponse } from './settings-sheets.js';

export function TuneScreen() {
  const { t, status, call, refresh } = useManager();
  const { say } = useTalk();
  const config = useResource('config');
  const [busy, act] = useAct();
  const [restarting, actRestart] = useAct();

  const [draft, setDraft] = useState<ConfigSettingsInput | null>(null);
  const [query, setQuery] = useState('');
  const [proxyOpen, setProxyOpen] = useState(false);
  const [yamlOpen, setYamlOpen] = useState(false);
  const [restartNeeded, setRestartNeeded] = useState(false);

  // Sync draft with server config whenever no local edits are pending.
  useEffect(() => {
    if (!config) return;
    setDraft((current) => {
      if (current === null) return offeredConfigSettings(config.settings);
      const saved = offeredConfigSettings(config.settings);
      return changedSettings(current, saved) === null ? saved : current;
    });
  }, [config]);

  if (!status || !config || !draft) {
    return <Page title={t('tuneview.title')}>{null}</Page>;
  }

  const saved = offeredConfigSettings(config.settings);
  const pending = changedSettings(draft, saved);
  const dirty = pending !== null;
  const proxyUrl = savedProxy(config.settings.requestProxyUrl);
  const proxyOn = config.settings.requestProxyEnabled && proxyUrl !== '';
  const proxySupported = config.supports?.requestProxy ?? true;
  const yamlName = configFileName(config.path);
  const stRunning = status.process.status === 'running';

  const noteSaveOutcome = (payload: ConfigSaveResponse, notify: boolean): void => {
    const restarted = payload.process?.status === 'running';
    if (restarted) {
      setRestartNeeded(false);
      if (notify) say(t('tuneview.savedRestarted'));
    } else if (payload.config?.restartRequired) {
      setRestartNeeded(true);
      if (notify) say(t('tuneview.saved'));
    } else if (notify) {
      say(t('tuneview.saved'));
    }
  };

  const setFlag = <K extends keyof ConfigSettingsInput>(key: K, value: ConfigSettingsInput[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  };

  const saveChanges = () => {
    if (!pending) return;
    act(async () => {
      try {
        const payload = await call<ConfigSaveResponse>('PUT', '/api/v1/config', { settings: pending });
        if (payload.config) setDraft(offeredConfigSettings(payload.config.settings));
        refresh('config');
        noteSaveOutcome(payload, true);
      } catch (error: unknown) {
        setDraft(saved);
        throw error;
      }
    });
  };

  const discard = () => {
    setDraft(saved);
  };

  const toggleProxy = (next: boolean) => {
    if (next) { setProxyOpen(true); return; }
    act(async () => {
      const payload = await call<ConfigSaveResponse>('PUT', '/api/v1/config', {
        settings: { requestProxyEnabled: false },
      });
      if (payload.config) setDraft((current) => (current ? { ...current, requestProxyEnabled: false } : current));
      refresh('config');
      say(t('settingsview.proxyOff'));
      noteSaveOutcome(payload, false);
    });
  };

  const restartSillyTavern = () => {
    actRestart(async () => {
      await call('POST', '/api/v1/process/restart');
      setRestartNeeded(false);
      say(t('tuneview.restarted'));
    });
  };

  const showDiskCache = matchesTuneQuery(query, `${t('tuneview.diskCache')} ${t('tuneview.diskCacheHint')} useDiskCache cache chat`);
  const showLazyLoad = matchesTuneQuery(query, `${t('tuneview.lazyLoad')} ${t('tuneview.lazyLoadHint')} lazyLoadCharacters chat`);
  const showCompression = matchesTuneQuery(query, `${t('tuneview.compression')} ${t('tuneview.compressionHint')} requestCompression chat`);
  const showChatBackups = matchesTuneQuery(query, `${t('tuneview.chatBackups')} backups.chat.enabled chat history`);
  const showChatGroup = showDiskCache || showLazyLoad || showCompression || showChatBackups;

  const showExt = matchesTuneQuery(query, `${t('tuneview.enableExtensions')} ${t('tuneview.extensionsHint')} extensions.enabled`);
  const showExtAuto = matchesTuneQuery(query, `${t('tuneview.autoUpdateExtensions')} extensions.autoUpdate`);
  const showExtGroup = showExt || showExtAuto;

  const showKeys = matchesTuneQuery(query, `${t('tuneview.allowKeysExposure')} ${t('tuneview.keysHint')} allowKeysExposure api key`);
  const showProxy = matchesTuneQuery(query, `${t('settingsview.proxy')} ${t('settingsview.proxyHint')} requestProxy`);
  const showYaml = matchesTuneQuery(query, `${yamlName} config.yaml yaml`);
  const showOtherGroup = showKeys || showProxy || showYaml;
  const hasAny = showChatGroup || showExtGroup || showOtherGroup;

  return <Page title={t('tuneview.title')}>
    {restartNeeded ? <Notice
      title={t('tuneview.restartTitle')}
      action={<Button size="small" tone="go" disabled={restarting} onClick={restartSillyTavern}>
        {t('tuneview.restartAct')}
      </Button>}
    /> : null}

    <div className="set-search">
      <Search size={18} className="set-search-ico" aria-hidden="true" />
      <input
        type="search"
        placeholder={t('tuneview.searchPlaceholder')}
        aria-label={t('tuneview.searchLabel')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {query ? <button
        type="button"
        className="set-search-clear"
        aria-label={t('tuneview.clearSearch')}
        onClick={() => setQuery('')}
      >
        <X size={16} aria-hidden="true" />
      </button> : null}
    </div>

    {!hasAny ? <div className="card card-pad center">
      <b>{t('tuneview.emptyTitle')}</b>
      <p className="sm mu">{t('tuneview.emptyBody')}</p>
    </div> : <div className="even">
      {showChatGroup ? <Group title={t('tuneview.chat')}>
        {showDiskCache ? <SwitchLine
          icon={Gauge}
          title={t('tuneview.diskCache')}
          hint={t('tuneview.diskCacheHint')}
          on={draft.useDiskCache === true}
          disabled={busy}
          onChange={(next) => setFlag('useDiskCache', next)}
        /> : null}
        {showLazyLoad ? <SwitchLine
          icon={Layers}
          title={t('tuneview.lazyLoad')}
          hint={t('tuneview.lazyLoadHint')}
          on={draft.lazyLoadCharacters === true}
          disabled={busy}
          onChange={(next) => setFlag('lazyLoadCharacters', next)}
        /> : null}
        {showCompression ? <SwitchLine
          icon={ArrowDownUp}
          title={t('tuneview.compression')}
          hint={t('tuneview.compressionHint')}
          on={draft.requestCompression === true}
          disabled={busy}
          onChange={(next) => setFlag('requestCompression', next)}
        /> : null}
        {showChatBackups ? <SwitchLine
          icon={History}
          title={t('tuneview.chatBackups')}
          hint={t('tuneview.chatBackupsHint', { count: config.settings.chatBackupCount })}
          on={draft.chatBackups === true}
          disabled={busy}
          onChange={(next) => setFlag('chatBackups', next)}
        /> : null}
      </Group> : null}

      {showExtGroup ? <Group title={t('tuneview.extensions')}>
        {showExt ? <SwitchLine
          icon={Puzzle}
          title={t('tuneview.enableExtensions')}
          hint={t('tuneview.extensionsHint')}
          on={draft.extensions === true}
          disabled={busy}
          onChange={(next) => setFlag('extensions', next)}
        /> : null}
        {showExtAuto ? <SwitchLine
          icon={RefreshCw}
          title={t('tuneview.autoUpdateExtensions')}
          on={draft.extensionAutoUpdate === true}
          disabled={busy || draft.extensions !== true}
          onChange={(next) => setFlag('extensionAutoUpdate', next)}
        /> : null}
      </Group> : null}

      {showOtherGroup ? <Group title={t('tuneview.other')} span>
        {showKeys ? <SwitchLine
          icon={Eye}
          title={t('tuneview.allowKeysExposure')}
          hint={t('tuneview.keysHint')}
          on={draft.allowKeysExposure === true}
          disabled={busy}
          onChange={(next) => setFlag('allowKeysExposure', next)}
        /> : null}
        {showProxy ? <Line
          icon={Globe}
          title={t('settingsview.proxy')}
          hint={proxySupported ? t('settingsview.proxyHint') : t('tuneview.proxyUnsupported')}
          {...(proxyOn && proxyUrl ? { note: maskProxy(proxyUrl) } : {})}
          end={<>
            {proxyOn ? <Button size="small" disabled={busy || !proxySupported} onClick={() => setProxyOpen(true)}>
              {t('settingsview.change')}
            </Button> : null}
            <Switch
              label={t('settingsview.proxy')}
              on={proxyOn}
              disabled={busy || !proxySupported}
              onChange={toggleProxy}
            />
          </>}
        /> : null}
        {showYaml ? <Line
          icon={FileCode2}
          title={yamlName}
          onPress={() => setYamlOpen(true)}
        /> : null}
      </Group> : null}
    </div>}

    {dirty ? <div className="set-savebar" role="region" aria-label={t('tuneview.unsaved')}>
      <b className="grow">{t('tuneview.unsaved')}</b>
      <Button size="small" disabled={busy} onClick={discard}>{t('tuneview.discard')}</Button>
      <Button size="small" tone="go" disabled={busy} onClick={saveChanges}>
        {stRunning ? t('tuneview.saveAndRestart') : t('tuneview.save')}
      </Button>
    </div> : null}

    {proxyOpen ? <ProxySheet
      initialUrl={config.settings.requestProxyUrl}
      onClose={() => setProxyOpen(false)}
      onSaved={(payload) => {
        if (payload.config) setDraft(offeredConfigSettings(payload.config.settings));
        noteSaveOutcome(payload, false);
      }}
    /> : null}
    {yamlOpen ? <YamlSheet
      fileName={yamlName}
      initial={config.rawYaml}
      onClose={() => setYamlOpen(false)}
      onSaved={(payload) => {
        if (payload.config) setDraft(offeredConfigSettings(payload.config.settings));
        noteSaveOutcome(payload, false);
      }}
    /> : null}
  </Page>;
}
