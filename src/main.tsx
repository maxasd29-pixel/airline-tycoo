import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import App from './App';

// Interface preferences only (never game progress) live in localStorage.
try {
  const theme = localStorage.getItem('gat:theme');
  if (theme === 'light') document.documentElement.dataset.theme = 'light';
} catch {
  /* storage unavailable - defaults apply */
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
