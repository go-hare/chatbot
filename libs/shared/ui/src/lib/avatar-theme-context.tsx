import { createContext, useContext, type ReactNode } from 'react';
import type { AvatarTheme } from '@chatbot/shared-util-domain';

const AvatarThemeContext = createContext<AvatarTheme>('crosspet');

export interface AvatarThemeProviderProps {
  readonly value: AvatarTheme;
  readonly children: ReactNode;
}

export function AvatarThemeProvider({
  value,
  children,
}: AvatarThemeProviderProps) {
  return (
    <AvatarThemeContext.Provider value={value}>
      {children}
    </AvatarThemeContext.Provider>
  );
}

export function useAvatarTheme(): AvatarTheme {
  return useContext(AvatarThemeContext);
}
