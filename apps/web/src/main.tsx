import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles.css';

// Không dùng StrictMode: nó chạy effect hai lần khi phát triển, tức là mở hai phiên điều khiển.
createRoot(document.getElementById('root')!).render(<App />);
