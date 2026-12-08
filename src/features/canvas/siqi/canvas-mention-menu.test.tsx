// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MentionMenu, fallbackCaretRect, mentionMenuPosition, textareaCaretRect } from './canvas-mention-menu';
import type { CanvasResourceReference } from './canvas-resource-references';

vi.mock('./siqi-i18n', () => ({ useSiqiTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./use-resolved-canvas-resource-references', () => ({ reportResourcePreviewFailure: vi.fn() }));
const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');

function rectangle(left: number, top: number, width: number, height: number): DOMRect {
    return { x: left, y: top, left, top, right: left + width, bottom: top + height, width, height, toJSON: () => ({}) };
}

function textareaAt(rect: DOMRect, width: number, height: number) {
    const textarea = document.createElement('textarea');
    textarea.style.lineHeight = '20px';
    Object.defineProperties(textarea, { offsetWidth: { value: width }, offsetHeight: { value: height } });
    vi.spyOn(textarea, 'getBoundingClientRect').mockReturnValue(rect);
    document.body.append(textarea);
    return textarea;
}

beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});

afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

describe('reference picker placement', () => {
    it('maps unscaled textarea caret and scroll offsets into a canvas zoomed to 254%', () => {
        const textarea = textareaAt(rectangle(100, 150, 508, 254), 200, 100);
        textarea.scrollTop = 2;
        textarea.scrollLeft = 4;
        vi.spyOn(HTMLSpanElement.prototype, 'getBoundingClientRect').mockReturnValue(rectangle(20, 10, 1, 20));

        const caret = textareaCaretRect(textarea, 0);
        expect(caret.left).toBeCloseTo(140.64);
        expect(caret.top).toBeCloseTo(170.32);
        expect(caret.height).toBeCloseTo(50.8);
    });

    it('scales padding and line height for an empty rich editor', () => {
        const anchor = textareaAt(rectangle(50, 60, 508, 254), 200, 100);
        anchor.style.paddingLeft = '8px';
        anchor.style.paddingTop = '4px';
        const caret = fallbackCaretRect(anchor);
        expect(caret.left).toBeCloseTo(70.32);
        expect(caret.top).toBeCloseTo(70.16);
        expect(caret.height).toBeCloseTo(50.8);
    });

    it.each([-1200, 1200])('keeps the menu visible when a panned editor is at y=%s', (top) => {
        const anchor = textareaAt(rectangle(1500, top, 508, 254), 200, 100);
        const position = mentionMenuPosition(anchor, 0, 640);
        const menuTop = position.showAbove ? position.top - position.maxHeight : position.top;
        const menuBottom = position.showAbove ? position.top : position.top + position.maxHeight;
        expect(position.left).toBeGreaterThanOrEqual(8);
        expect(position.left + position.width).toBeLessThanOrEqual(window.innerWidth - 8);
        expect(menuTop).toBeGreaterThanOrEqual(8);
        expect(menuBottom).toBeLessThanOrEqual(window.innerHeight - 8);
    });
});

describe('reference picker keyboard controls', () => {
    it('accepts search input, selects with arrow keys and Enter, and closes with Escape', () => {
        const anchor = textareaAt(rectangle(20, 40, 200, 100), 200, 100);
        const references: CanvasResourceReference[] = [1, 2].map(index => ({ id: `image-${index}`, nodeId: `node-${index}`, kind: 'image', label: `图${index}`, title: `AI 图片${index}`, active: true }));
        const onSelect = vi.fn();
        const onQueryChange = vi.fn();
        const onClose = vi.fn();
        render(<MentionMenu anchor={anchor} connectedReferences={references} assetReferences={[]} filteredReferences={[]}
            query="" cursorOffset={0} preferredWidth={640} onQueryChange={onQueryChange} onClose={onClose} onSelect={onSelect} />);
        const input = screen.getByRole('textbox', { name: 'canvasB.mention.searchLabel' });
        fireEvent.change(input, { target: { value: 'AI 图片' } });
        expect(onQueryChange).toHaveBeenCalledWith('AI 图片');
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'ArrowDown' });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledExactlyOnceWith(references[1]);
        fireEvent.keyDown(input, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledOnce();
    });
});
