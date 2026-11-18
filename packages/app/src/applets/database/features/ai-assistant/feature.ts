import { Gauge, MessageSquareText, Sparkles, Wrench } from '@lucide/vue';

import { defineFeature, type ContextKeys, type MenuContext } from '#app/shell/types';
import { createAssistant, EXPLAIN_PANEL, setAssistant, useAssistant } from './composables/assistant';

// The AI assistant in the editor (WP 5.17, AI-5 to AI-9; plan §3.7): Ask (⌘L) writes SQL as a suggestion the user
// accepts or rejects, Explain query answers in a side panel, and Fix with AI proposes a fix of a failed statement as a
// diff, and Why is this slow? explains the tab's plan from the plan alone. It reaches the query tab only through the `queryEditor` service and command ids. The core builds what is sent
// from opted-in connections; the user sees it first; the AI never runs anything, and text accepted from it runs with
// origin `ai`. Everything here is hidden while AI is off.

const aiOn = (): boolean => useAssistant()?.enabled() ?? false;
const onQueryTab = (c: ContextKeys): boolean => aiOn() && c['tab.type'] === 'query';

export default defineFeature({
  id: 'ai-assistant',
  overlays: [() => import('./components/AssistantOverlay.vue')],
  panels: [
    {
      id: EXPLAIN_PANEL,
      location: 'right',
      title: 'aiAssistant.panel.title',
      icon: Sparkles,
      order: 20,
      component: () => import('./components/ExplainPanel.vue'),
      when: aiOn,
    },
  ],
  commands: [
    {
      id: 'ai.ask',
      title: 'aiAssistant.command.ask',
      category: 'aiAssistant.category',
      icon: Sparkles,
      keybinding: { key: 'Mod+L' },
      when: onQueryTab,
      run: (args: { tabId?: string; resultId?: string } | undefined) => useAssistant()?.openAsk(args ?? {}),
    },
    {
      id: 'ai.explainQuery',
      title: 'aiAssistant.command.explainQuery',
      category: 'aiAssistant.category',
      icon: MessageSquareText,
      when: onQueryTab,
      run: (args: { tabId?: string } | undefined) => useAssistant()?.explainQuery(args ?? {}),
    },
    {
      id: 'ai.explainPlan',
      title: 'aiAssistant.command.explainPlan',
      category: 'aiAssistant.category',
      icon: Gauge,
      when: onQueryTab,
      run: (args: { tabId?: string } | undefined) => useAssistant()?.explainPlan(args ?? {}),
    },
    {
      id: 'ai.fixError',
      title: 'aiAssistant.command.fixError',
      category: 'aiAssistant.category',
      icon: Wrench,
      when: onQueryTab,
      run: (args: { tabId?: string; index?: number } | undefined) => useAssistant()?.fixError(args ?? {}),
    },
    {
      id: 'ai.viewContext',
      title: 'aiAssistant.command.viewContext',
      category: 'aiAssistant.category',
      palette: false,
      when: () => {
        const assistant = useAssistant();
        return aiOn() && (assistant?.ask.value !== null || assistant?.explain.value !== null);
      },
      run: () => useAssistant()?.viewContext(),
    },
  ],
  menus: [
    {
      menu: 'resultToolbar',
      command: 'ai.ask',
      title: 'aiAssistant.askAboutRows',
      // The toolbar adds the result's id.
      args: (c: MenuContext) => ({ tabId: c.target?.tabId }),
      group: '3-ai',
      order: 1,
    },
    { menu: 'app.query', command: 'ai.ask', group: '6-ai', order: 1 },
    { menu: 'app.query', command: 'ai.explainQuery', group: '6-ai', order: 2 },
    { menu: 'app.query', command: 'ai.fixError', group: '6-ai', order: 3 },
  ],
  setup(ctx) {
    const assistant = createAssistant(ctx);
    setAssistant(assistant);
    void ctx.core.ai
      .status()
      .then((status) => (assistant.status.value = status))
      .catch(() => undefined);
    // Also sent when a connection's access changes. Off closes the box, the panel and the dialog.
    const off = ctx.core.on('ai.changed', (status) => {
      assistant.status.value = status;
      if (!status.enabled) assistant.closeAll();
    });
    return () => {
      off();
      assistant.closeAll();
      setAssistant(null);
    };
  },
});
