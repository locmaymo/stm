/**
 * The project's terms, disclaimer, privacy and notices, rendered with the
 * console's own Sheet so SignIn, Welcome and Settings share one view over the
 * compiled legal bundle.
 */
import { useEffect, useRef, useState } from 'react';
import {
  legalBundle, legalReadingMinutes, type LegalDocument, type LegalDocumentId,
} from '../../../../packages/legal/src/index.js';
import type { Translate } from '../i18n.js';
import type { LocaleCode } from '../preferences.js';
import { Button, Sheet } from './kit.js';

export interface LegalSheetProps {
  readonly onClose: () => void;
  readonly t: Translate;
  readonly locale: LocaleCode;
  readonly initialDocument?: LegalDocumentId;
}

export function LegalSheet({ onClose, t, locale, initialDocument = 'terms' }: LegalSheetProps) {
  const bundle = legalBundle(locale);
  const [docId, setDocId] = useState<LegalDocumentId>(initialDocument);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const current = bundle.documents.find((entry) => entry.id === docId) ?? bundle.documents[0];

  useEffect(() => {
    bodyRef.current?.scrollIntoView?.({ block: 'start' });
  }, [docId]);

  if (!current) return null;

  return <Sheet t={t} title={t('legal.title')} onClose={onClose} wide>
    <p className="sm mu">{t('legal.effective', { date: formatLegalDate(bundle.meta.effective, locale), revision: bundle.meta.revision })}</p>
    <div className="legal-tabs" role="tablist" aria-label={t('legal.documents')}>
      {bundle.documents.map((entry) => (
        <Button
          key={entry.id}
          size="small"
          tone={entry.id === current.id ? 'go' : 'plain'}
          role="tab"
          aria-selected={entry.id === current.id}
          onClick={() => setDocId(entry.id)}
        >
          {entry.short}
        </Button>
      ))}
    </div>
    <div ref={bodyRef}>
      <LegalArticle document={current} t={t} />
    </div>
    <div className="line">
      <a
        className="sm grow"
        href={`${bundle.meta.site}${locale === 'en' ? '' : `/${locale}`}/${current.id}`}
        target="_blank"
        rel="noreferrer noopener"
      >
        {t('legal.online')}
      </a>
      <Button size="small" onClick={onClose}>{t('kit.close')}</Button>
    </div>
  </Sheet>;
}

function LegalArticle({ document, t }: { document: LegalDocument; t: Translate }) {
  return <article className="legal-body">
    <div className="stack-s">
      <h2>{document.title}</h2>
      <p className="mu">{document.summary}</p>
      <p className="sm mu">{t('legal.readingTime', { minutes: legalReadingMinutes(document) })}</p>
    </div>
    {document.sections.map((section, index) => (
      <section key={section.id} aria-labelledby={`legal-${document.id}-${section.id}`}>
        <h3 id={`legal-${document.id}-${section.id}`}>{index + 1}. {section.heading}</h3>
        {section.body.map((paragraph, position) => <p key={position}>{paragraph}</p>)}
      </section>
    ))}
  </article>;
}

function formatLegalDate(iso: string, locale: LocaleCode): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale === 'vi' ? 'vi-VN' : 'en-GB', {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    }).format(date);
  } catch {
    return iso;
  }
}
