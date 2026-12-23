import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles.css';

// No StrictMode: it runs effects twice in development, which would open two remote sessions.
createRoot(document.getElementById('root')!).render(<App />);
