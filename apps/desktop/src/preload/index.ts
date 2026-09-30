import { contextBridge, ipcRenderer } from 'electron';

import { CONNECT_CORE_CHANNEL, CORE_PORT_CHANNEL, CORE_PORT_MESSAGE } from '../shared/handshake';

// Pass the core port into the page: Electron's documented pattern for context-isolated windows.
ipcRenderer.on(CORE_PORT_CHANNEL, (event) => {
  window.postMessage({ type: CORE_PORT_MESSAGE }, '*', event.ports);
});

contextBridge.exposeInMainWorld('freeTableBootstrap', {
  requestCorePort: (): void => {
    ipcRenderer.send(CONNECT_CORE_CHANNEL);
  },
});
