import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { initSession } from './auth/session';
import './cart/cartStore';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found');

// Restore the session from the httpOnly refresh cookie once, before the first render settles.
// Called outside React so StrictMode's double effects can never trigger two rotating refreshes.
void initSession();

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
