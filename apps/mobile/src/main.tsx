import { render } from 'preact';
import { App } from './app.tsx';
import { setup } from './lib/native.ts';

setup();
void navigator.storage?.persist?.().catch(() => undefined);
render(<App />, document.getElementById('app')!);
