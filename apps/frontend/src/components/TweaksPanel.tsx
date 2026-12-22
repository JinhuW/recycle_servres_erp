import { useEffect, useRef, type RefObject } from 'react';
import { useT } from '../lib/i18n';
import { useAuth } from '../lib/auth';
import { useTweaks } from '../lib/tweaks';
import { useEscapeKey } from '../lib/useEscapeKey';
import { Icon } from './Icon';
import { RolePreviewSelect } from './RolePreviewSelect';

// The signed-in person's own view settings, opened from their name at the
// foot of the sidebar. It used to float in the window's corner, where it sat
// over row actions and footers on half the pages.
export function TweaksMenu({ onClose, anchor }: {
  onClose: () => void;
  /** The button that opened it: a click there toggles, so it isn't "outside". */
  anchor: RefObject<HTMLElement | null>;
}) {
  const { t, lang, setLang } = useT();
  const { density, setDensity } = useTweaks();
  const { user } = useAuth();
  const ref = useRef<HTMLDivElement>(null);

  useEscapeKey(onClose);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (ref.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [onClose, anchor]);

  return (
    <div ref={ref} className="tweaks-pop" role="dialog" aria-label={t('tweaks')}>
      <div className="tweaks-pop-head">
        <span>{t('tweaks')}</span>
        <button type="button" className="btn ghost icon-only sm" onClick={onClose} aria-label={t('close')} title={t('close')}>
          <Icon name="x" size={14} />
        </button>
      </div>

      <TweakRadio
        label={t('languageLabel')}
        hint={t('tweaksLanguageHint')}
        value={lang}
        onChange={(v) => setLang(v as 'en' | 'zh')}
        options={[
          { value: 'en', label: 'English' },
          { value: 'zh', label: '中文' },
        ]}
      />

      <TweakRadio
        label={t('density')}
        value={density}
        onChange={(v) => setDensity(v as 'comfortable' | 'compact')}
        options={[
          { value: 'comfortable', label: t('comfortable') },
          { value: 'compact', label: t('compact') },
        ]}
      />

      {user?.role === 'manager' && (
        <div className="tweak-section">
          <div className="tweak-label">{t('roleViewLabel')}</div>
          <RolePreviewSelect />
        </div>
      )}
    </div>
  );
}

function TweakRadio<T extends string>({
  label, hint, value, options, onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="tweak-section">
      <div className="tweak-label">{label}</div>
      <div className="seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            className={o.value === value ? 'active' : ''}
            onClick={() => onChange(o.value)}
            aria-pressed={o.value === value}
          >
            {o.label}
          </button>
        ))}
      </div>
      {hint && <div className="tweak-hint">{hint}</div>}
    </div>
  );
}
