import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  FluentProvider,
  createLightTheme,
  type BrandVariants,
} from '@fluentui/react-components';
import { GateDirectory } from './pages/GateDirectory';
import { GateDashboard } from './pages/GateDashboard';

const turnstileBrand: BrandVariants = {
  10: '#04070B',
  20: '#0D131B',
  30: '#141D29',
  40: '#1B2738',
  50: '#223146',
  60: '#2A3C56',
  70: '#324866',
  80: '#1E293B',
  90: '#334155',
  100: '#475569',
  110: '#64748B',
  120: '#94A3B8',
  130: '#CBD5E1',
  140: '#E2E8F0',
  150: '#F1F5F9',
  160: '#F8FAFC',
};

const turnstileTheme = {
  ...createLightTheme(turnstileBrand),
  fontFamilyBase: "'Public Sans', system-ui, -apple-system, sans-serif",
  fontFamilyNumeric: "'JetBrains Mono', ui-monospace, monospace",
  borderRadiusMedium: '10px',
  borderRadiusLarge: '14px',
};

export default function App() {
  return (
    <FluentProvider theme={turnstileTheme} style={{ backgroundColor: 'transparent' }}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<GateDirectory />} />
          <Route path="/gates/:id" element={<GateDashboard />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </FluentProvider>
  );
}
