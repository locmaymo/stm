/**
 * Profile management sheet for the Data screen: switch, create, rename, and delete.
 */
import { useState } from 'react';
import type { Profile } from '../../../../packages/contracts/src/index.js';
import { Button, Field, Icon, Sheet, useTalk } from './kit.js';
import { Refusal, useAct, useManager } from './manager.js';

export function ProfileSheet({
  profiles,
  activeProfileId,
  onClose,
}: {
  readonly profiles: readonly Profile[];
  readonly activeProfileId: string | null;
  readonly onClose: () => void;
}) {
  const { t, call, refresh } = useManager();
  const { say, ask } = useTalk();
  const [busy, act] = useAct();
  const [view, setView] = useState<'list' | 'create' | 'rename'>('list');
  const [name, setName] = useState('');
  const active = profiles.find((profile) => profile.id === activeProfileId) ?? profiles[0] ?? null;

  const activate = (profile: Profile) => {
    act(async () => {
      await call('POST', `/api/v1/profiles/${encodeURIComponent(profile.id)}/activate`);
      refresh('profiles', 'summary', 'health', 'kept', 'snapshots');
      onClose();
      say(t('dataview.profileSwitched', { name: profile.name }));
    });
  };

  const create = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    act(async () => {
      await call('POST', '/api/v1/profiles', { name: trimmed, layout: 'data' });
      refresh('profiles');
      setView('list');
      setName('');
      say(t('dataview.profileCreated', { name: trimmed }));
    });
  };

  const rename = () => {
    if (!active) return;
    const trimmed = name.trim();
    if (!trimmed || trimmed === active.name) return;
    act(async () => {
      const path = `/api/v1/profiles/${encodeURIComponent(active.id)}`;
      try {
        await call('PATCH', path, { name: trimmed });
      } catch (error: unknown) {
        // Fall back to PUT when the server exposes rename under PUT instead of PATCH.
        if (error instanceof Refusal && (error.status === 404 || error.status === 405)) {
          await call('PUT', path, { name: trimmed });
        } else {
          throw error;
        }
      }
      refresh('profiles');
      setView('list');
      setName('');
      say(t('dataview.profileRenamed', { name: trimmed }));
    });
  };

  const confirmDelete = (profile: Profile) => {
    ask({
      title: t('dataview.deleteProfileTitle', { name: profile.name }),
      text: <p className="mu">{t('dataview.deleteProfileBody')}</p>,
      act: t('dataview.delete'),
      tone: 'bad',
      onYes: () => {
        act(async () => {
          await call('DELETE', `/api/v1/profiles/${encodeURIComponent(profile.id)}`);
          refresh('profiles');
          say(t('dataview.profileDeleted', { name: profile.name }));
        });
      },
    });
  };

  const title = view === 'create'
    ? t('dataview.newProfile')
    : view === 'rename'
    ? t('dataview.rename')
    : t('dataview.profilesTitle');

  return <Sheet t={t} title={title} onClose={() => { if (!busy) onClose(); }}>
    {view === 'list' ? <div className="card rows">
      {profiles.map((profile) => {
        const isActive = profile.id === active?.id;
        return <div key={profile.id} className="row row-tall">
          {isActive
            ? <span className="grow">
              <b>{profile.name}</b><br />
              <span className="sm mu">{t('dataview.profileActive')}</span>
            </span>
            : <button type="button" className="grow" disabled={busy} onClick={() => activate(profile)}>
              <b>{profile.name}</b>
            </button>}
          {isActive
            ? <>
              <span className="tone-go"><Icon name="tick" /></span>
              <Button size="small" disabled={busy} onClick={() => { setName(profile.name); setView('rename'); }}>
                {t('dataview.rename')}
              </Button>
            </>
            : <Button size="small" tone="bad" disabled={busy} onClick={() => confirmDelete(profile)}>
              {t('dataview.delete')}
            </Button>}
        </div>;
      })}
      <button type="button" className="row row-tall" disabled={busy} onClick={() => { setName(''); setView('create'); }}>
        <span className="grow">
          <b>{t('dataview.newProfile')}</b><br />
          <span className="sm mu">{t('dataview.newProfileNote')}</span>
        </span>
      </button>
    </div> : null}

    {view === 'create' ? <form className="stack" onSubmit={(event) => { event.preventDefault(); create(); }}>
      <Field label={t('dataview.profileName')} value={name} onChange={(event) => setName(event.target.value)} autoFocus autoComplete="off" />
      <div className="half">
        <Button disabled={busy} onClick={() => setView('list')}>{t('dataview.cancel')}</Button>
        <Button type="submit" tone="go" disabled={busy || !name.trim()}>{t('dataview.create')}</Button>
      </div>
    </form> : null}

    {view === 'rename' ? <form className="stack" onSubmit={(event) => { event.preventDefault(); rename(); }}>
      <Field label={t('dataview.profileName')} value={name} onChange={(event) => setName(event.target.value)} autoFocus autoComplete="off" />
      <div className="half">
        <Button disabled={busy} onClick={() => setView('list')}>{t('dataview.cancel')}</Button>
        <Button type="submit" tone="go" disabled={busy || !name.trim() || name.trim() === active?.name}>{t('dataview.save')}</Button>
      </div>
    </form> : null}
  </Sheet>;
}
