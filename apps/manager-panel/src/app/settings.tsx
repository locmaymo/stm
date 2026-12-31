/**
 * Main Settings tab: four groups matching the design (SillyTavern, STM, This
 * device, Other), wired to live manager resources and sheets.
 */
import { useState } from 'react';
import {
  BarChart3, BatteryCharging, Cpu, Info, KeyRound, Languages, Lock, LogOut,
  Moon, Palette, Play, ScrollText, SlidersHorizontal, Sun, SunMoon, Trash2, Wrench,
} from 'lucide-react';
import type { LegalDocumentId } from '../../../../packages/legal/src/index.js';
import type { LocaleCode, ThemeMode } from '../preferences.js';
import { Button, useTalk } from './kit.js';
import { LegalSheet } from './legal-sheet.js';
import { Refusal, useAct, useManager, useResource } from './manager.js';
import { Choice, Group, Line, Page, SwitchLine } from './parts.js';
import { PasswordSheet, PinSheet } from './password.js';
import type { Place } from './shell.js';
import {
  activeVersionLabel, keepOnlineIntervals, shouldShowKeepOnline, sillyTavernUpdate,
} from './settings-model.js';
import { AboutSheet, ResetConfirmSheet, ResetPasswordSheet } from './settings-sheets.js';
import { StmUpdateRow } from './settings-stm-update.js';
import { VersionSheet } from './version.js';

export function SettingsScreen({ go }: { go: (place: Place) => void }) {
  const { t, status, preferences, changePreferences, fromApp, signOut, call, refresh } = useManager();
  const { say, ask } = useTalk();
  const installations = useResource('installations');
  const versions = useResource('versions');
  const startup = useResource('startup');
  const config = useResource('config');
  const online = useResource('online');
  const extras = useResource('extras');
  const session = useResource('session');
  const [busy, act] = useAct();

  const [versionOpen, setVersionOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [legalDoc, setLegalDoc] = useState<LegalDocumentId | null>(null);
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  const [startupPending, setStartupPending] = useState<boolean | null>(null);
  const [onlinePending, setOnlinePending] = useState<boolean | null>(null);
  const [minutesPending, setMinutesPending] = useState<number | null>(null);
  const [telemetryPending, setTelemetryPending] = useState<boolean | null>(null);

  if (!status) return null;

  const versionValue = activeVersionLabel(installations?.installations, installations?.activeInstallationId, config);
  const stUpdate = sillyTavernUpdate(versions?.versions, installations?.installations, installations?.activeInstallationId);
  const showKeepOnline = shouldShowKeepOnline(online);
  const keepOnlineOn = onlinePending ?? online?.enabled ?? false;
  const keepOnlineMinutes = minutesPending ?? online?.minutes ?? 15;
  const pinConfigured = status.security.passwordConfigured;
  const hasManagerPassword = session ? session.managerPassword === true : !fromApp;

  const toggleStartup = (next: boolean) => {
    setStartupPending(next);
    act(async () => {
      try {
        await call('PUT', '/api/v1/startup', { autoStartSillyTavern: next });
        refresh('startup');
      } finally { setStartupPending(null); }
    });
  };

  const toggleKeepOnline = (next: boolean) => {
    setOnlinePending(next);
    act(async () => {
      try {
        await call('PUT', '/api/v1/online', { enabled: next });
        refresh('online');
        say(t(next ? 'settingsview.keepOnlineOn' : 'settingsview.keepOnlineOff'));
      } finally { setOnlinePending(null); }
    });
  };

  const changeKeepOnlineMinutes = (minutes: number) => {
    setMinutesPending(minutes);
    act(async () => {
      try {
        await call('PUT', '/api/v1/online', { enabled: true, minutes });
        refresh('online');
      } finally { setMinutesPending(null); }
    });
  };

  const toggleTelemetry = (next: boolean) => {
    setTelemetryPending(next);
    act(async () => {
      try {
        await call('PUT', '/api/v1/extras', { telemetry: next });
        refresh('extras');
        say(t(next ? 'settingsview.telemetryOn' : 'settingsview.telemetryOff'));
      } finally { setTelemetryPending(null); }
    });
  };

  const signOutAllDevices = () => {
    ask({
      title: t('settingsview.signOutDevicesTitle'),
      text: <p>{t('settingsview.signOutDevicesBody')}</p>,
      act: t('settingsview.signOutDevicesAct'),
      tone: 'bad',
      onYes: () => act(async () => {
        await call('DELETE', '/api/v1/access/sessions');
        say(t('settingsview.signedOutDevices'));
      }),
    });
  };

  const runPasswordlessReset = () => {
    setResetConfirmOpen(false);
    act(async () => {
      try {
        const payload = await call<{ failures?: ReadonlyArray<{ path: string }> }>('POST', '/api/v1/reset', { password: '' });
        const failed = payload.failures?.length ?? 0;
        say(failed > 0 ? t('settingsview.resetPartial', { count: failed }) : t('settingsview.resetDone'));
        window.setTimeout(() => { window.location.reload(); }, failed > 0 ? 3500 : 1200);
      } catch (caught: unknown) {
        if (caught instanceof Refusal && caught.code === 'invalid_password') {
          setResetPasswordOpen(true);
          return;
        }
        throw caught;
      }
    });
  };

  const startOver = () => {
    ask({
      title: t('settingsview.resetTitle'),
      text: <p>{t('settingsview.resetBody')}</p>,
      act: t('settingsview.resetContinue'),
      tone: 'bad',
      onYes: () => {
        if (session?.managerPassword !== false) setResetPasswordOpen(true);
        else setResetConfirmOpen(true);
      },
    });
  };

  const versionDisplay = stUpdate
    ? <span className="tag tag-go">{t('settingsview.updateAvailable')}</span>
    : versionValue || undefined;

  return <Page title={t('shell.settings')}>
    <div className="even">
      <Group title={t('settingsview.sillytavern')}>
        <Line
          icon="sillytavern"
          title={t('settingsview.stVersion')}
          {...(versionDisplay ? { value: versionDisplay } : {})}
          onPress={() => setVersionOpen(true)}
        />
        {startup
          ? <SwitchLine
            icon={Play}
            title={t('settingsview.autoStart')}
            on={startupPending ?? startup.startup.autoStartSillyTavern}
            disabled={busy}
            onChange={toggleStartup}
          />
          : <Line icon={Play} title={t('settingsview.autoStart')} />}
        <Line icon={SlidersHorizontal} title={t('tuneview.title')} onPress={() => go('tune')} />
      </Group>

      <Group title={t('settingsview.stm')}>
        <Line
          icon={Languages}
          title={t('settingsview.language')}
          end={<Choice<LocaleCode>
            small
            label={t('settingsview.language')}
            value={preferences.locale}
            options={[{ id: 'vi', label: 'Tiếng Việt' }, { id: 'en', label: 'English' }]}
            onPick={(next) => changePreferences({ locale: next })}
          />}
        />
        <Line
          icon={Palette}
          title={t('settingsview.theme')}
          end={<Choice<ThemeMode>
            small
            label={t('settingsview.theme')}
            value={preferences.theme}
            options={[
              { id: 'auto', label: t('settingsview.themeAuto'), icon: SunMoon },
              { id: 'light', label: t('settingsview.themeLight'), icon: Sun },
              { id: 'dark', label: t('settingsview.themeDark'), icon: Moon },
            ]}
            onPick={(next) => changePreferences({ theme: next })}
          />}
        />
        <StmUpdateRow />
      </Group>

      <Group title={t('settingsview.thisDevice')}>
        <Line icon={Cpu} title={t('machineview.title')} onPress={() => go('machine')} />
        {showKeepOnline && online ? <div>
          <SwitchLine
            icon={BatteryCharging}
            title={t('settingsview.keepOnline')}
            hint={t('settingsview.keepOnlineHint')}
            {...(online.enabled && online.status === 'unreachable'
              ? { note: <span className="tone-bad">{t('settingsview.keepOnlineUnreachable')}</span> }
              : {})}
            on={keepOnlineOn}
            disabled={busy}
            onChange={toggleKeepOnline}
          />
          {keepOnlineOn ? <div className="set-sub set-choice-fit">
            <Choice<string>
              small
              label={t('settingsview.keepOnlineEvery')}
              value={String(keepOnlineMinutes)}
              disabled={busy}
              options={keepOnlineIntervals(keepOnlineMinutes).map((minutes) => ({
                id: String(minutes),
                label: t('settingsview.keepOnlineMinutes', { count: minutes }),
              }))}
              onPick={(next) => changeKeepOnlineMinutes(Number(next))}
            />
          </div> : null}
        </div> : null}
        <Line
          icon={KeyRound}
          title={t('settingsview.pin')}
          hint={t('settingsview.pinHint')}
          value={pinConfigured ? t('settingsview.set') : t('settingsview.notSet')}
          end={<Button size="small" onClick={() => setPinOpen(true)}>
            {pinConfigured ? t('settingsview.change') : t('settingsview.setNow')}
          </Button>}
        />
        {pinConfigured ? <Line
          icon={LogOut}
          danger
          title={t('settingsview.signOutDevices')}
          disabled={busy}
          onPress={signOutAllDevices}
        /> : null}
        {!fromApp || session?.managerPassword ? <Line
          icon={Lock}
          title={t('settingsview.password')}
          {...(hasManagerPassword ? { value: t('settingsview.set') } : {})}
          end={<Button size="small" onClick={() => setPasswordOpen(true)}>
            {hasManagerPassword ? t('settingsview.change') : t('settingsview.setNow')}
          </Button>}
        /> : null}
        {!fromApp ? <Line
          icon={LogOut}
          danger
          title={t('settingsview.signOut')}
          onPress={signOut}
        /> : null}
        <Line icon={Wrench} title={t('advancedview.title')} onPress={() => go('advanced')} />
      </Group>

      <Group title={t('settingsview.other')}>
        <Line icon={ScrollText} title={t('settingsview.logs')} onPress={() => go('logs')} />
        {extras
          ? <SwitchLine
            icon={BarChart3}
            title={t('settingsview.telemetry')}
            hint={t('settingsview.telemetryHint')}
            on={telemetryPending ?? extras.extras.telemetry}
            disabled={busy}
            onChange={toggleTelemetry}
          />
          : <Line icon={BarChart3} title={t('settingsview.telemetry')} hint={t('settingsview.telemetryHint')} />}
        <Line icon={Info} title={t('settingsview.about')} onPress={() => setAboutOpen(true)} />
        <Line icon={Trash2} danger title={t('settingsview.reset')} disabled={busy} onPress={startOver} />
      </Group>
    </div>

    {versionOpen ? <VersionSheet onClose={() => setVersionOpen(false)} /> : null}
    {pinOpen ? <PinSheet onClose={() => setPinOpen(false)} /> : null}
    {passwordOpen ? <PasswordSheet onClose={() => setPasswordOpen(false)} onSaved={() => refresh('session')} /> : null}
    {aboutOpen ? <AboutSheet
      onClose={() => setAboutOpen(false)}
      onOpenLegal={(doc) => { setAboutOpen(false); setLegalDoc(doc); }}
    /> : null}
    {legalDoc ? <LegalSheet
      onClose={() => setLegalDoc(null)}
      t={t}
      locale={preferences.locale}
      initialDocument={legalDoc}
    /> : null}
    {resetPasswordOpen ? <ResetPasswordSheet onClose={() => setResetPasswordOpen(false)} /> : null}
    {resetConfirmOpen ? <ResetConfirmSheet
      onClose={() => setResetConfirmOpen(false)}
      onConfirm={runPasswordlessReset}
    /> : null}
  </Page>;
}
