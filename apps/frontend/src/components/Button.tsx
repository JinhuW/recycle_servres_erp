import { forwardRef, type ButtonHTMLAttributes } from 'react';

// The one button. `.btn` and its variants in tokens.css are the look; this
// names them, so a page can't reach for a class that doesn't exist
// (`btn-primary` rendered as a plain outline for months) or hand-roll a red
// fill. DESIGN.md §7 has when to use which.
export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'accent' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

/** The class list for a variant and size, for the few links styled as buttons. */
export function buttonClass(variant: ButtonVariant = 'secondary', size: ButtonSize = 'md', extra?: string): string {
  return ['btn', variant === 'secondary' ? null : variant, size === 'md' ? null : size, extra]
    .filter(Boolean).join(' ');
}

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
};

export const Button = forwardRef<HTMLButtonElement, Props>(function Button(
  { variant = 'secondary', size = 'md', className, type = 'button', ...rest }, ref,
) {
  return <button ref={ref} type={type} className={buttonClass(variant, size, className)} {...rest} />;
});
