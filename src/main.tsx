import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

// The app is not meant to be embedded. The page is served statically, without
// headers of its own to say so, so it is enforced here.
if (window.self === window.top) {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
