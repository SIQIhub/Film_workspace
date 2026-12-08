// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkbenchPage } from './WorkbenchPage';
import { useWorkbenchStore } from '../store/workbenchStore';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./WorkbenchComposer', () => ({ WorkbenchComposer: () => null }));
vi.mock('./GenerationCard', () => ({ GenerationCard: () => null }));
vi.mock('./ConversationProjectPicker', () => ({ ConversationProjectPicker: () => null }));

const initialState = useWorkbenchStore.getState();
afterEach(() => { cleanup(); useWorkbenchStore.setState(initialState); vi.unstubAllGlobals(); });

it('opens, toggles and switches history menus after the click event has finished', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useWorkbenchStore.setState({ initialized: true, initialize: async () => {}, selectedConversationId: 'one', tasks: {},
    conversations: {
      one: { id: 'one', title: 'First', createdAt: 1, updatedAt: 1, pinnedAt: null, projectId: null },
      two: { id: 'two', title: 'Second', createdAt: 2, updatedAt: 2, pinnedAt: 2, projectId: null },
    },
  });
  render(<StrictMode><WorkbenchPage onSettings={() => {}} /></StrictMode>);
  const first = screen.getByRole('button', { name: 'First · rework.more' });
  const second = screen.getByRole('button', { name: 'Second · rework.more' });
  fireEvent.click(first);
  expect(screen.getByRole('menuitem', { name: 'ui.workbench.pin' })).toBeTruthy();
  fireEvent.click(first);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(first);
  fireEvent.click(second);
  expect(screen.getAllByRole('menu')).toHaveLength(1);
  expect(screen.getByRole('menuitem', { name: 'ui.workbench.unpin' })).toBeTruthy();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('heading', { name: 'First' })).toBeTruthy();
});
