import { useEffect } from 'react';
import { MotionConfig } from 'motion/react';
import { Renderer } from '@openuidev/react-lang';
import { ThemeProvider } from '@openuidev/react-ui';
import { GlassBackdrop } from '@/components/glass/GlassBackdrop';
import { SettingsPanel } from '@/components/SettingsPanel';
import { library } from '@/openui/library';
import { ENTRY_LAYOUT, WORKSPACE_LAYOUT } from '@/openui/layouts';
import { useStore } from '@/state/store';

/** OpenUI dark theme mapped to the workspace's obsidian palette (see styles/flagship.css). */
const darkTheme = {
  background: '#09090B',
  foreground: '#111115',
  popoverBackground: '#141418',
  sunkLight: '#111115',
  sunk: '#09090B',
  sunkDeep: '#060608',
  elevatedLight: '#16161B',
  elevated: '#16161B',
  elevatedStrong: '#1F1F26',
  borderDefault: '#26262C',
  borderInteractive: '#34343C',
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
    // reducedMotion="user": with prefers-reduced-motion, motion drops transform and layout animation.
    <MotionConfig reducedMotion="user">
      <GlassBackdrop />
      <ThemeProvider mode="dark" darkTheme={darkTheme}>
        <Renderer
          response={screen === 'entry' ? ENTRY_LAYOUT : WORKSPACE_LAYOUT}
          library={library}
          isStreaming={false}
          onError={(errors) => errors.length > 0 && console.error('OpenUI layout error', JSON.stringify(errors))}
        />
        {/* Settings is reachable from the entry screen and the workspace, so it sits outside both layouts. */}
        <SettingsPanel />
      </ThemeProvider>
    </MotionConfig>
  );
}
