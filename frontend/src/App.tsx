import { useEffect } from 'react';
import { Renderer } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-ui';
import { library } from '@/openui/library';
import { ENTRY_LAYOUT, WORKSPACE_LAYOUT } from '@/openui/layouts';
import { useStore } from '@/state/store';

/** OpenUI dark theme mapped to the workspace palette. */
const darkTheme = {
  background: '#0C0E12',
  foreground: '#13161B',
  popoverBackground: '#191D24',
  sunkLight: '#13161B',
  sunk: '#0C0E12',
  sunkDeep: '#090A0D',
  elevatedLight: '#191D24',
  elevated: '#191D24',
  elevatedStrong: '#222832',
  borderDefault: '#30343C',
  borderInteractive: '#3D424B',
  borderAccent: '#83A6D3',
  textNeutralPrimary: '#E4E8EF',
  textNeutralSecondary: '#9299A5',
  textNeutralTertiary: '#737D8D',
  textBrand: '#83A6D3',
  interactiveAccentDefault: '#83A6D3',
  interactiveAccentHover: '#9DB9DE',
  interactiveAccentPressed: '#6C91C2',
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
