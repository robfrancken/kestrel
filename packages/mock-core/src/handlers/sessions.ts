import { configureSession, sessionState, updateSession } from '../runtime/connections';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'sessions.configure': (params, { mock }) => structuredClone(configureSession(mock, params)),
  'sessions.state': ({ connectionId, sessionKey }, { mock }) =>
    structuredClone(sessionState(mock, connectionId, sessionKey)),
  'sessions.close': ({ connectionId, sessionKey }, { mock }) => {
    const state = sessionState(mock, connectionId, sessionKey);
    updateSession(mock, state, { open: false, transaction: 'idle', busy: false });
  },
});
