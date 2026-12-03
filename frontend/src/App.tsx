import { useEffect } from 'react';
import { Renderer } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-ui';
import { library } from '@/openui/library';
import { ENTRY_LAYOUT, WORKSPACE_LAYOUT } from '@/openui/layouts';
import { useStore } from '@/state/store';

/** OpenUI dark theme mapped to the workspace palette. */
const darkTheme = {
  background: '#0B0F14',
  foreground: '#111821',
  popoverBackground: '#17212D',
  sunkLight: '#111821',
  sunk: '#0B0F14',
  sunkDeep: '#080B0F',
  elevatedLight: '#17212D',
  elevated: '#17212D',
  elevatedStrong: '#1D2937',
  borderDefault: '#263342',
  borderInteractive: '#33445A',
  borderAccent: '#60A5FA',
  textNeutralPrimary: '#E6EDF5',
  textNeutralSecondary: '#8B9BAE',
  textNeutralTertiary: '#66768A',
  textBrand: '#60A5FA',
  interactiveAccentDefault: '#60A5FA',
  interactiveAccentHover: '#8BBDFB',
  interactiveAccentPressed: '#3B82F6',
  fontBody: "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  fontCode: "'JetBrains Mono', ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace",
};

export function App() {
  const screen = useStore((s) => s.screen);
  useEffect(() => {
    void useStore.getState().init();
  }, []);
  return (
    <ThemeProvider mode="dark" darkTheme={darkTheme}>
      <Renderer
        response={screen === 'entry' ? ENTRY_LAYOUT : WORKSPACE_LAYOUT}
        library={library}
        isStreaming={false}
        onError={(errors) => errors.length > 0 && console.error('OpenUI layout error', JSON.stringify(errors))}
      />
    </ThemeProvider>
  );
}
