import { useId } from 'react';
import { SELL_ORDER_FEE_NAME_MAX, SELL_ORDER_FEE_TYPES, type SellOrderFeeType } from '@recycle-erp/shared';
import { useT } from '../lib/i18n';

// What a fee was for. Other asks for a name. `phone` draws the phone form's
// chips and fields.
export function FeeTypeField({ type, name, onChange, phone }: {
  type: SellOrderFeeType; name: string;
  onChange: (v: { feeType?: SellOrderFeeType; feeName?: string }) => void;
  phone?: boolean;
}) {
  const { t } = useT();
  const id = useId();
  return (
    <>
      <div className={phone ? 'ph-field' : undefined}>
        <div className="label" id={id + 'l'}>{t('feeType')}</div>
        <div className={phone ? 'acct-ph-kinds' : 'acct-kinds'} role="group" aria-labelledby={id + 'l'}>
          {SELL_ORDER_FEE_TYPES.map(k => (
            <button key={k} type="button" aria-pressed={type === k} onClick={() => onChange({ feeType: k })}
                    className={phone ? 'ph-chip-btn ' + (type === k ? 'active' : '') : undefined}>
              {t('feeType_' + k)}
            </button>
          ))}
        </div>
      </div>
      {type === 'other' && (
        <div className={phone ? 'ph-field' : 'field'}>
          <label className="label" htmlFor={id + 'n'}>{t('feeName')}</label>
          <input id={id + 'n'} className="input" value={name} maxLength={SELL_ORDER_FEE_NAME_MAX}
                 placeholder={t('feeNamePh')} onChange={e => onChange({ feeName: e.target.value })} />
        </div>
      )}
    </>
  );
}
