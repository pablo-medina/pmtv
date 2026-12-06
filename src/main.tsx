import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/manrope';
import './common.css';
import { applyLayout } from './layout-styles';
import App from './App';
import { NativeOsdWindow } from './NativeOsdWindow';
import { android, desktop, television } from './bridge';
import { startSpatialNavigation } from './spatial-navigation';

if (desktop) {
  document.documentElement.classList.add('desktop-app');
  document.addEventListener('contextmenu', (event) => event.preventDefault());
}
if (android) {
  document.documentElement.classList.add('android-app');
  if (television) document.documentElement.classList.add('tv-app');
  startSpatialNavigation();
}

// App and the native player's controls switch to the preferred layout once it is known.
applyLayout('classic');

const overlay = window.location.hash === '#player-osd';
if (overlay) {
  document.documentElement.classList.add('osd-window');
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>{overlay ? <NativeOsdWindow /> : <App />}</React.StrictMode>,
);
