import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { FeedbackProvider } from './components/ui';
import { applyUiScale, getSettings } from './lib/appSettings';
import './index.css';

applyUiScale(getSettings().uiScale);

const root = createRoot(document.getElementById('root')!);

// A synlexa.com sign-in callback (`?studio_auth=callback`) boots the app
// normally: App completes the handshake in this tab and the Studio tab that
// started sign-in picks the new session up through the storage event.
root.render(
  <StrictMode>
    <FeedbackProvider>
      <App />
    </FeedbackProvider>
  </StrictMode>,
);
