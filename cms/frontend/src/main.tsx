import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { installNativeGpsBridge } from './lib/nativeGpsBridge';
import './index.css';

// PWA-only: clears any legacy native GPS bridge; browser watchPosition owns GPS.
installNativeGpsBridge();

registerSW({
  immediate: true,
  onOfflineReady() {
    // App shell precached; API/OTP remain network-only.
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
