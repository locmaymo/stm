/** Which set of chats SillyTavern uses: pick one, or start an empty one. */
import { useState } from 'react';
import type { Profile } from '../../../../packages/contracts/src/index.js';
import { Bar, Button, Field, Options, Sheet, useTalk } from './kit.js';
import { useAct, useManager } from './manager.js';

export function ProfileSheet({ profiles, activeProfileId, onClose }: {
  readonly profiles: readonly Profile[];
  readonly activeProfileId: string | null;
  readonly onClose: () => void;
}) {
  const { t, call, refresh } = useManager();
  const { say } = useTalk();
  const [busy, act] = useAct();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const wanted = name.trim();

  const use = (profile: Profile) => act(async () => {
    await call('POST', `/api/v1/profiles/${encodeURIComponent(profile.id)}/activate`);
    refresh('profiles', 'summary', 'health', 'kept', 'snapshots');
    say(t('dataview.profileSwitched', { name: profile.name }));
    onClose();
  });
  const create = () => act(async () => {
    await call('POST', '/api/v1/profiles', { name: wanted, layout: 'data' });
    refresh('profiles');
    say(t('dataview.profileCreated', { name: wanted }));
    setCreating(false);
    setName('');
  });

  return <Sheet t={t} title={t(creating ? 'dataview.newProfile' : 'dataview.profilesTitle')} onClose={() => { if (!busy) onClose(); }}>
    {creating ? <form className="stack" onSubmit={(event) => { event.preventDefault(); if (wanted) create(); }}>
      <Field label={t('dataview.profileName')} value={name} onChange={(event) => setName(event.target.value)} autoFocus autoComplete="off" />
      <div className="half">
        <Button disabled={busy} onClick={() => setCreating(false)}>{t('dataview.cancel')}</Button>
        <Button type="submit" tone="go" disabled={busy || !wanted}>{t('dataview.create')}</Button>
      </div>
    </form> : <>
      <Options items={profiles.map((profile) => ({
        id: profile.id,
        label: profile.name,
        note: profile.id === activeProfileId ? t('dataview.profileActive') : '',
        on: profile.id === activeProfileId,
        disabled: busy,
        onPick: () => { if (profile.id !== activeProfileId) use(profile); },
      }))} />
      {busy ? <Bar percent={null} /> : null}
      <Button full disabled={busy} onClick={() => setCreating(true)}>{t('dataview.newProfile')}</Button>
    </>}
  </Sheet>;
}
