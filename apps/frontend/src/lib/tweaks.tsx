import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react';
import { useAuth } from './auth';
import { usePreference } from './preferences';
import { effectiveUser, type EffectiveUser } from './rolePreview';

export type Density = 'comfortable' | 'compact';

export type Tweaks = {
  density: Density;
};

type TweaksState = Tweaks & {
  setDensity: (d: Density) => void;
};

const Ctx = createContext<TweaksState | null>(null);

// Thin facade over usePreference so call-sites don't change. Density
// lives in the per-user preferences blob; this file just maps the key onto the
// existing useTweaks API.
export function TweaksProvider({ children }: { children: ReactNode }) {
  const [density, setDensity] = usePreference('tweaks.density', 'comfortable');

  useEffect(() => {
    document.body.dataset.density = density;
  }, [density]);

  const value = useMemo<TweaksState>(
    () => ({ density, setDensity }),
    [density, setDensity],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTweaks(): TweaksState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTweaks must be used inside <TweaksProvider>');
  return v;
}

/** The signed-in user as the app should treat them: in a preview, the previewed role. */
export function useEffectiveUser(): EffectiveUser {
  const { user } = useAuth();
  return useMemo(() => effectiveUser(user), [user]);
}
