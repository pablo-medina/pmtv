import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/manrope';
import './styles.css';
import App from './App';
import { NativeOsdWindow } from './NativeOsdWindow';

const overlay = window.location.hash === '#player-osd';
if (overlay) document.documentElement.classList.add('osd-window');

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{overlay ? <NativeOsdWindow /> : <App />}</React.StrictMode>,
);
